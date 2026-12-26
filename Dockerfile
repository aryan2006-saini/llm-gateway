FROM node:24-slim AS console
WORKDIR /console
COPY console/package.json console/package-lock.json ./
RUN npm ci
COPY console .
RUN npm run build

FROM ghcr.io/astral-sh/uv:0.14-python3.13-bookworm-slim AS build
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

FROM python:3.13-slim-bookworm
WORKDIR /app
RUN useradd --system --no-create-home gateway
COPY --from=build /app/.venv .venv
COPY gateway gateway
COPY --from=console /console/dist console/dist
ENV PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1 GATEWAY_CONFIG=/app/config.yaml
USER gateway
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s \
  CMD ["python", "-c", "import urllib.request as r; r.urlopen('http://127.0.0.1:8000/healthz', timeout=2)"]
# On SIGTERM running requests get 50 s, so allow the container at least 60 s to stop.
CMD ["uvicorn", "gateway.app:app", "--host", "0.0.0.0", "--port", "8000", \
  "--timeout-graceful-shutdown", "50"]
