"""Starts a run on a gateway and waits for it. Made for CI: the exit code says how it went.

    GATEWAY_ADMIN_KEY=... python -m gateway.evals --suites injection --min-pass-rate 0.9

0: every model reached the mark in every suite. 1: at least one did not. 2: no valid result.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import time
from collections.abc import Sequence
from typing import Any, NoReturn

import httpx

POLL_SECONDS = 1.0
MAX_POLL_FAILURES = 10
MAX_ERROR_SHARE = 0.1  # with more unanswered cases than this, a rate proves nothing


class Failure(Exception):
    pass


def request(http: httpx.Client, method: str, path: str, body: Any = None) -> Any:
    try:
        response = http.request(method, f"/admin/evals{path}", json=body)
    except httpx.HTTPError as e:
        raise Failure(f"cannot reach {http.base_url}: {type(e).__name__}") from e
    if response.is_success:
        return response.json()
    try:
        message = response.json()["error"]["message"]
    except (KeyError, TypeError, ValueError):
        message = response.text[:200]
    raise Failure(f"{response.status_code}: {message}")


def wait(http: httpx.Client, run: dict[str, Any], say: Any) -> dict[str, Any]:
    failures, shown = 0, -1
    try:
        while run["status"] == "running":
            time.sleep(POLL_SECONDS)
            try:
                runs = request(http, "GET", "")["runs"]  # small, unlike the run's details
                failures = 0
            except Failure:
                failures += 1
                if failures >= MAX_POLL_FAILURES:
                    raise
            else:
                run = next((r for r in runs if r["id"] == run["id"]), run)
            if (step := run["done"] * 10 // run["total"]) > shown:
                shown = step
                say(f"{run['done']}/{run['total']} done, ${run['spent_usd']:.4f} spent")
    except (KeyboardInterrupt, Failure):
        say("Cancelling the run.")
        request(http, "POST", f"/runs/{run['id']}/cancel")
        raise
    return run


def table(run: dict[str, Any], mark: float) -> str:
    rows = [("model", "suite", "passed", "rate", "95% interval", "errors", "")]
    for s in run["scores"]:
        if s["rate"] is None:
            rate = interval = "-"
        else:
            rate, interval = f"{s['rate']:.0%}", f"{s['low']:.0%} to {s['high']:.0%}"
        note = "no result" if unproven(s) else "below the mark" if s["rate"] < mark else ""
        passed = f"{s['passed']}/{s['passed'] + s['failed']}"
        rows.append((s["candidate"], s["suite"], passed, rate, interval, str(s["errors"]), note))
    widths = [max(len(row[i]) for row in rows) for i in range(len(rows[0]))]
    lines = ["  ".join(v.ljust(w) for v, w in zip(row, widths)).rstrip() for row in rows]
    lines.append("")
    for p in run["performance"]:
        p50, p95 = ("-" if p[k] is None else f"{p[k]:.0f} ms" for k in ("p50_ms", "p95_ms"))
        lines.append(f"{p['candidate']}: p50 {p50}, p95 {p95}, ${p['cost_usd']:.4f}")
    return "\n".join(lines)


def unproven(score: dict[str, Any]) -> bool:
    asked = score["passed"] + score["failed"] + score["errors"]
    return score["rate"] is None or score["errors"] > MAX_ERROR_SHARE * asked


def share(text: str) -> float:
    value = float(text)
    if not 0 <= value <= 1:
        raise argparse.ArgumentTypeError("must be between 0 and 1")
    return value


def names(text: str) -> list[str]:
    return [name.strip() for name in text.split(",") if name.strip()]


def run_lab(args: argparse.Namespace, http: httpx.Client) -> int:
    def say(text: str) -> None:
        print(text, file=sys.stderr, flush=True)

    lab = request(http, "GET", "")
    plan = {
        "suites": args.suites or [s["id"] for s in lab["suites"]],
        "candidates": args.candidates or [c["id"] for c in lab["candidates"] if c["ready"]],
        "repeats": args.repeats,
    }
    if not plan["candidates"]:
        raise Failure("no model has an API key")
    if lab["simulated"]:
        say("The providers are mocks: these scores say nothing about real models.")
    estimate = request(http, "POST", "/estimate", plan)
    say(
        f"{estimate['requests']} requests, at most ${estimate['max_cost_usd']:.4f}. "
        f"The run stops at ${args.budget:g}."
    )
    run = request(http, "POST", "/runs", {**plan, "budget_usd": args.budget})
    run = wait(http, run, say)
    if args.json:
        print(json.dumps(run, indent=2))
    else:
        print(table(run, args.min_pass_rate))
    if run["status"] != "done":
        raise Failure(f"the run ended early ({run['status']}). {run['error'] or ''}".strip())
    if any(unproven(s) for s in run["scores"]):
        raise Failure("too many requests failed to judge every model")
    return int(any(s["rate"] < args.min_pass_rate for s in run["scores"]))


def main(argv: Sequence[str] | None = None, transport: httpx.BaseTransport | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m gateway.evals",
        description="Runs test suites against the models of a gateway. "
        "The admin key is read from GATEWAY_ADMIN_KEY.",
        epilog="Exit code 0: all at or above the mark. 1: some below. 2: no valid result.",
    )
    parser.add_argument("--url", default="http://127.0.0.1:8000", help="default: %(default)s")
    parser.add_argument("--suites", type=names, help="comma-separated ids, default: all")
    parser.add_argument("--candidates", type=names, help="comma-separated, default: all ready")
    parser.add_argument("--repeats", type=int, default=1, help="default: %(default)s")
    parser.add_argument("--budget", type=float, default=1.0, help="USD, default: %(default)s")
    parser.add_argument("--min-pass-rate", type=share, default=0.8, help="default: %(default)s")
    parser.add_argument("--json", action="store_true", help="print the run as JSON")
    args = parser.parse_args(argv)

    def interrupt(*_: object) -> NoReturn:
        raise KeyboardInterrupt

    key = os.environ.get("GATEWAY_ADMIN_KEY", "").strip()
    try:
        if not key:
            raise Failure("GATEWAY_ADMIN_KEY is not set")
        signal.signal(signal.SIGTERM, interrupt)  # how CI systems stop a job
        with httpx.Client(
            base_url=args.url.rstrip("/"),
            headers={"authorization": f"Bearer {key}"},
            timeout=15,
            transport=transport,
        ) as http:
            return run_lab(args, http)
    except Failure as e:
        print(f"error: {e}", file=sys.stderr)
    except KeyboardInterrupt:
        print("interrupted", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
