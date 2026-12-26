#!/bin/bash
# Runs the whole demo locally: redis, mock providers, gateway, prometheus, grafana.
# Builds the web console first if its sources changed. Ctrl-C stops everything it started. Data and logs live in .run/.
set -u
cd "$(dirname "$0")/.." || exit 1
ROOT=$PWD
RUN=$ROOT/.run
PY=$ROOT/.venv/bin/python
NAMES=()
PIDS=()

die() { echo "error: $*" >&2; exit 1; }

find_tool() { # path under .tools, command name on PATH
  if [ -x ".tools/$1" ]; then echo "$ROOT/.tools/$1"; else command -v "$2"; fi
}

port_free() { ! nc -z 127.0.0.1 "$1" 2>/dev/null; }

start() { # name, command...
  local name=$1
  shift
  "$@" >"$RUN/logs/$name.log" 2>&1 &
  NAMES+=("$name")
  PIDS+=($!)
}

wait_for() { # name, seconds, command that succeeds once it is up
  local name=$1 deadline=$((SECONDS + $2))
  shift 2
  until "$@" >/dev/null 2>&1; do
    [ $SECONDS -lt $deadline ] || { tail -20 "$RUN/logs/$name.log" >&2; die "$name did not come up, see .run/logs/$name.log"; }
    check_children
    sleep 0.3
  done
}

check_children() {
  local i
  for i in "${!PIDS[@]}"; do
    kill -0 "${PIDS[$i]}" 2>/dev/null && continue
    tail -20 "$RUN/logs/${NAMES[$i]}.log" >&2
    die "${NAMES[$i]} stopped, see .run/logs/${NAMES[$i]}.log"
  done
}

stop_all() {
  trap '' INT TERM
  trap - EXIT
  [ ${#PIDS[@]} -gt 0 ] || return
  echo "Stopping..."
  kill "${PIDS[@]}" 2>/dev/null
  local deadline=$((SECONDS + 10))
  while [ $SECONDS -lt $deadline ] && kill -0 "${PIDS[@]}" 2>/dev/null; do sleep 0.2; done
  local pid
  for pid in "${PIDS[@]}"; do kill -9 "$pid" 2>/dev/null; done
  wait 2>/dev/null
}

build_console() {
  local built=console/dist/index.html
  local sources=(console/src console/public console/index.html console/package-lock.json console/vite.config.*)
  [ -d console/src ] || { echo "console/src not found, starting without the console"; return; }
  [ -f $built ] && [ -z "$(find "${sources[@]}" -newer $built -print -quit 2>/dev/null)" ] && return
  if ! command -v npm >/dev/null; then
    echo "npm not found, not building the console"
  elif [ ! -d console/node_modules ]; then
    echo "console/node_modules is missing, not building the console (run: cd console && npm ci)"
  else
    echo "Building the console..."
    (cd console && npm run build) >"$RUN/logs/console.log" 2>&1 \
      || { tail -20 "$RUN/logs/console.log" >&2; echo "console build failed, see .run/logs/console.log" >&2; }
  fi
}

trap stop_all EXIT
trap 'exit 0' INT TERM

[ -x "$PY" ] || die ".venv is missing, run: uv sync"
REDIS=$(find_tool redis/src/redis-server redis-server) || die "redis-server not found in .tools/redis or on PATH"
PROMETHEUS=$(find_tool prometheus/prometheus prometheus) || echo "prometheus not found, skipping it"
GRAFANA=$(find_tool grafana/bin/grafana grafana) || echo "grafana not found, skipping it"

ports="6380 9100 8000"
[ -n "$PROMETHEUS" ] && ports="$ports 9090"
[ -n "$GRAFANA" ] && ports="$ports 3000"
for port in $ports; do
  port_free "$port" || die "port $port is already in use (see: lsof -nP -iTCP:$port -sTCP:LISTEN)"
done

mkdir -p "$RUN/logs" "$RUN/redis" "$RUN/prometheus" "$RUN/grafana/plugins"

build_console

start redis "$REDIS" --port 6380 --bind 127.0.0.1 --dir "$RUN/redis" --appendonly yes
wait_for redis 10 nc -z 127.0.0.1 6380

start mock "$PY" -m uvicorn dev.mock_upstream:app --host 127.0.0.1 --port 9100 --no-access-log
wait_for mock 15 curl -fs http://127.0.0.1:9100/control

# The demo config wins over a REDIS_URL left in the shell, which could point at a real Redis.
start gateway env -u REDIS_URL GATEWAY_CONFIG="$ROOT/config.demo.yaml" "$PY" -m uvicorn gateway.app:app \
  --host 127.0.0.1 --port 8000 --timeout-graceful-shutdown 5
wait_for gateway 15 curl -fs http://127.0.0.1:8000/readyz

if [ -n "$PROMETHEUS" ]; then
  start prometheus "$PROMETHEUS" --config.file=ops/prometheus/prometheus.yml \
    --storage.tsdb.path="$RUN/prometheus" --web.listen-address=127.0.0.1:9090
  wait_for prometheus 30 curl -fs http://127.0.0.1:9090/-/ready
fi

if [ -n "$GRAFANA" ]; then
  export PROMETHEUS_URL=http://127.0.0.1:9090 DASHBOARDS_PATH="$ROOT/ops/grafana/dashboards"
  export GF_SERVER_HTTP_ADDR=127.0.0.1 GF_SERVER_HTTP_PORT=3000
  export GF_PATHS_DATA="$RUN/grafana" GF_PATHS_LOGS="$RUN/logs" GF_PATHS_PLUGINS="$RUN/grafana/plugins"
  export GF_PATHS_PROVISIONING="$ROOT/ops/grafana/provisioning"
  export GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH="$DASHBOARDS_PATH/llm-gateway.json"
  # Read-only without a login, and no admin account with a default password.
  export GF_AUTH_ANONYMOUS_ENABLED=true GF_AUTH_ANONYMOUS_ORG_ROLE=Viewer GF_AUTH_DISABLE_LOGIN_FORM=true
  export GF_SECURITY_DISABLE_INITIAL_ADMIN_CREATION=true
  # Nothing may call home or download.
  export GF_ANALYTICS_REPORTING_ENABLED=false GF_ANALYTICS_CHECK_FOR_UPDATES=false
  export GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES=false GF_ANALYTICS_FEEDBACK_LINKS_ENABLED=false
  export GF_PLUGINS_PREINSTALL_DISABLED=true GF_PLUGINS_PREINSTALL_AUTO_UPDATE=false
  export GF_PLUGINS_PUBLIC_KEY_RETRIEVAL_DISABLED=true GF_PLUGINS_PLUGIN_ADMIN_ENABLED=false
  export GF_NEWS_NEWS_FEED_ENABLED=false GF_SECURITY_DISABLE_GRAVATAR=true
  # The home path is where the install keeps conf/ and public/.
  if [ -d .tools/grafana/conf ]; then
    start grafana "$GRAFANA" server --homepath "$ROOT/.tools/grafana"
  else
    start grafana "$GRAFANA" server
  fi
  wait_for grafana 90 curl -fs http://127.0.0.1:3000/api/health
fi

echo
echo "Gateway     http://127.0.0.1:8000   (keys: demo-search, demo-support, demo-research)"
if [ -f console/dist/index.html ]; then
  echo "Console     http://127.0.0.1:8000/console/   (admin key: demo-admin)"
else
  echo "Console     not built"
fi
echo "Mock APIs   http://127.0.0.1:9100/control"
[ -n "$PROMETHEUS" ] && echo "Prometheus  http://127.0.0.1:9090/alerts"
[ -n "$GRAFANA" ] && echo "Dashboard   http://127.0.0.1:3000"
echo
echo "Send traffic:  .venv/bin/python dev/traffic.py --seconds 120 --outage openai"
echo "               .venv/bin/python dev/traffic.py --seconds 0   (until Ctrl-C)"
echo "Ctrl-C stops everything."

while :; do
  check_children
  sleep 1
done
