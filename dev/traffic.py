"""Sends mixed traffic through the gateway.

    .venv/bin/python dev/traffic.py --seconds 120 --outage openai
    .venv/bin/python dev/traffic.py --seconds 0

With --outage, that provider is broken for the middle third of the run and then restored.
--seconds 0 runs until Ctrl-C; an outage then takes the second minute of every three.
"""

from __future__ import annotations

import argparse
import asyncio
import math
import random
import signal
import time
from collections import Counter
from typing import Any

import httpx

GATEWAY = "http://127.0.0.1:8000"
MOCK = "http://127.0.0.1:9100"
TEAMS = {"search": 5, "support": 3, "research": 1}  # relative share of the traffic
MODELS = {  # what each team mostly uses
    "search": {"fast": 8, "smart": 1, "local": 1},
    "support": {"fast": 5, "smart": 4, "local": 1},
    "research": {"fast": 1, "smart": 5, "local": 2},
}
# Share of requests, words of context sent along, output limit.
SHAPES = [
    (50, (0, 40), (60, 200)),  # a quick question
    (35, (100, 600), (150, 500)),  # an answer from a few documents
    (12, (800, 3000), (300, 800)),  # a long document
    (3, (5000, 12000), (500, 1000)),  # a whole codebase
]
QUESTIONS = [
    "Summarise our refund policy in two sentences.",
    "Write a polite reply to a customer whose parcel is late.",
    "Which of these search results best answers the question, and why?",
    "Explain exponential backoff to a new engineer.",
    "List the open action items from these meeting notes.",
]
WORDS = "the order was sent to our customer after a short delay and support has replied".split()
LEAVES_EARLY = 0.02  # share of streams that the client abandons
WAVE_SECONDS = 90  # traffic swells and fades by half around the average


def make_request(team: str) -> dict[str, Any]:
    shape = random.choices(SHAPES, [share for share, _, _ in SHAPES])[0]
    _, context_words, output_limit = shape
    messages = [{"role": "user", "content": random.choice(QUESTIONS)}]
    if words := random.randint(*context_words):
        context = " ".join(random.choices(WORDS, k=words))
        messages.insert(0, {"role": "system", "content": f"Use this context: {context}"})
    return {
        "model": random.choices(list(MODELS[team]), list(MODELS[team].values()))[0],
        "messages": messages,
        "max_tokens": random.randint(*output_limit),
        "stream": random.random() < 0.6,
    }


async def send(client: httpx.AsyncClient, results: Counter) -> None:
    team = random.choices(list(TEAMS), list(TEAMS.values()))[0]
    body = make_request(team)
    headers = {"authorization": f"Bearer demo-{team}"}
    leaves_after = random.randint(3, 30) if random.random() < LEAVES_EARLY else None
    served_by, status = "-", "no answer"
    try:
        async with client.stream(
            "POST", f"{GATEWAY}/v1/chat/completions", json=body, headers=headers
        ) as response:
            served_by = response.headers.get("x-gateway-provider", "-")
            status = str(response.status_code)
            text, lines = "", 0
            async for line in response.aiter_lines():
                text, lines = line or text, lines + 1
                if body["stream"] and response.is_success and lines == leaves_after:
                    status += " left early"
                    break
            else:
                if body["stream"] and response.is_success and text != "data: [DONE]":
                    status += " cut off"
    except httpx.HTTPError as e:
        status = type(e).__name__
    results[team, status, served_by] += 1


def outage_due(elapsed: float, seconds: float) -> bool:
    if not seconds:
        elapsed, seconds = elapsed % 180, 180
    return seconds / 3 <= elapsed < seconds * 2 / 3


async def set_mode(client: httpx.AsyncClient, provider: str, mode: str) -> None:
    response = await client.post(f"{MOCK}/control/{provider}", json={"mode": mode})
    response.raise_for_status()
    print(f"{time.strftime('%H:%M:%S')}  {provider}: {mode}", flush=True)


async def run(args: argparse.Namespace, results: Counter) -> None:
    # SIGTERM should also reach the `finally` that restores the provider.
    asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, asyncio.current_task().cancel)
    pending: set[asyncio.Task] = set()
    broken = False
    async with httpx.AsyncClient(timeout=60) as client:
        try:
            started = time.monotonic()
            while (elapsed := time.monotonic() - started) < (args.seconds or math.inf):
                outage = outage_due(elapsed, args.seconds)
                if args.outage and outage != broken:
                    broken = outage or broken  # restore even if the call below is interrupted
                    await set_mode(client, args.outage, "error" if outage else "ok")
                    broken = outage
                task = asyncio.create_task(send(client, results))
                pending.add(task)
                task.add_done_callback(pending.discard)
                wave = 1 + 0.5 * math.sin(2 * math.pi * elapsed / WAVE_SECONDS)
                await asyncio.sleep(random.expovariate(args.rps * wave))
            await asyncio.gather(*pending)
        finally:
            for task in pending:
                task.cancel()
            if broken:
                await set_mode(client, args.outage, "ok")


def summary(results: Counter) -> None:
    print(f"\n{'team':<10}{'status':<16}{'served by':<12}{'requests':>8}")
    for (team, status, served_by), count in sorted(results.items()):
        print(f"{team:<10}{status:<16}{served_by:<12}{count:>8}")
    print(f"{'total':<38}{results.total():>8}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Send mixed traffic through the gateway.")
    parser.add_argument("--seconds", type=float, default=60, help="0 runs until Ctrl-C")
    parser.add_argument("--rps", type=float, default=4, help="average requests per second")
    parser.add_argument("--outage", choices=["openai", "anthropic", "ollama"])
    args = parser.parse_args()
    results: Counter = Counter()
    try:
        asyncio.run(run(args, results))
    except (KeyboardInterrupt, asyncio.CancelledError):
        print("interrupted")
    finally:
        summary(results)


if __name__ == "__main__":
    main()
