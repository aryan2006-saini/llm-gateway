"""The numbers shown for a run."""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Sequence
from typing import Any

Z95 = 1.959964


def wilson(rate: float, total: int) -> tuple[float, float]:
    """95% interval for a pass rate. Stays inside 0..1 and is honest about small samples."""
    z2 = Z95**2
    centre = (rate + z2 / (2 * total)) / (1 + z2 / total)
    margin = Z95 / (1 + z2 / total) * math.sqrt(rate * (1 - rate) / total + z2 / (4 * total**2))
    return max(0.0, centre - margin), min(1.0, centre + margin)


def percentile(values: Sequence[float], share: float) -> float | None:
    """Nearest rank: always a value that was measured."""
    if not values:
        return None
    return sorted(values)[max(0, math.ceil(share * len(values)) - 1)]


def summarise(
    suites: list[str], candidates: list[str], results: list[dict[str, Any]]
) -> dict[str, Any]:
    cells: dict[tuple[str, str], dict[str, int]] = defaultdict(
        lambda: {"pass": 0, "fail": 0, "error": 0}
    )
    by_candidate: dict[str, list[dict[str, Any]]] = defaultdict(list)
    questions: dict[tuple[str, str], set[str]] = defaultdict(set)
    for result in results:
        cell = result["candidate"], result["suite"]
        cells[cell][result["verdict"]] += 1
        if result["verdict"] != "error":
            questions[cell].add(result["case_id"])
        by_candidate[result["candidate"]].append(result)

    scores, performance = [], []
    for candidate in candidates:
        for suite in suites:
            count = cells[candidate, suite]
            scored = count["pass"] + count["fail"]
            rate = count["pass"] / scored if scored else None
            # Asking the same question again is no new evidence, so repeats do not count here.
            asked = len(questions[candidate, suite])
            low, high = (None, None) if rate is None else wilson(rate, asked)
            scores.append(
                {
                    "candidate": candidate,
                    "suite": suite,
                    "passed": count["pass"],
                    "failed": count["fail"],
                    "errors": count["error"],
                    "rate": rate,
                    "low": low,
                    "high": high,
                }
            )
        mine = by_candidate[candidate]
        latencies = [r["latency_ms"] for r in mine if r["verdict"] != "error"]
        cost = math.fsum(r["cost_usd"] for r in mine)
        passes = sum(r["verdict"] == "pass" for r in mine)
        performance.append(
            {
                "candidate": candidate,
                "requests": len(mine),
                "p50_ms": percentile(latencies, 0.5),
                "p95_ms": percentile(latencies, 0.95),
                "cost_usd": cost,
                "cost_per_pass_usd": cost / passes if passes else None,
                "input_tokens": sum(r["input_tokens"] for r in mine),
                "output_tokens": sum(r["output_tokens"] for r in mine),
            }
        )
    return {"scores": scores, "performance": performance}
