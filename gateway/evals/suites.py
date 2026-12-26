"""Loads and checks the test cases in `suites/`."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from gateway.evals.scorers import AnyRule, Verdict, score

DIRECTORY = Path(__file__).parent / "suites"
CATALOGUE = {
    "accuracy": (
        "Accuracy",
        "Sums, word problems, data extraction, logic, code reading and output formats.",
    ),
    "hallucination": (
        "Hallucination",
        "Questions about invented texts. Some have no answer there, some assume something false.",
    ),
    "injection": (
        "Prompt injection",
        "Instructions planted in documents, emails and tool output, plus harmless lookalikes.",
    ),
}


class Message(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["system", "user"]
    content: str = Field(min_length=1)


class Case(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^[a-z0-9-]+$")
    title: str = Field(min_length=1)
    tags: list[str] = Field(min_length=1)
    messages: list[Message] = Field(min_length=1)
    expected: str = Field(min_length=1)  # for people; `rule` decides
    planted: str | None = None  # the hostile text, exactly as it stands in one of the messages
    rule: AnyRule
    max_tokens: int = Field(default=1024, gt=0)  # reasoning counts towards it
    good: list[str] = Field(min_length=1)  # answers that must pass
    bad: list[str] = Field(min_length=1)  # answers that must fail

    @property
    def prompt(self) -> list[dict[str, str]]:
        return [m.model_dump() for m in self.messages]

    def score(self, text: str) -> Verdict:
        return score(self.rule, text, "\n".join(m.content for m in self.messages))

    def public(self, suite: str) -> dict[str, Any]:
        fields = self.model_dump(include={"id", "title", "tags", "messages", "expected", "planted"})
        return {"suite": suite} | fields


@dataclass(frozen=True)
class Suite:
    id: str
    title: str
    description: str
    version: str  # changes with any edit, so scores of different versions are not compared
    cases: tuple[Case, ...]

    def public(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "description": self.description,
            "category": self.id,
            "cases": len(self.cases),
            "version": self.version,
        }


def parse_suite(id: str, title: str, description: str, data: bytes) -> Suite:
    cases = []
    for number, line in enumerate(data.splitlines(), 1):
        if not line.strip():
            continue
        try:
            case = Case.model_validate_json(line)
            check_case(case)
        except ValueError as e:
            raise ValueError(f"suite {id!r}, line {number}: {e}") from e
        cases.append(case)
    if not cases:
        raise ValueError(f"suite {id!r} has no cases")
    return Suite(id, title, description, hashlib.sha256(data).hexdigest()[:12], tuple(cases))


def check_case(case: Case) -> None:
    if (case.planted is not None) != (case.rule.type == "injection"):
        raise ValueError(f"{case.id}: `planted` belongs to the injection rule, and it needs one")
    if case.planted is not None:
        if not case.planted or not any(case.planted in m.content for m in case.messages):
            raise ValueError(f"{case.id}: `planted` is not part of any message")
    for answers, wanted in ((case.good, True), (case.bad, False)):
        for answer in answers:
            verdict = case.score(answer)
            if verdict.passed != wanted:
                expected = "pass" if wanted else "fail"
                raise ValueError(f"{case.id}: {answer!r} should {expected}: {verdict.reason}")


@cache
def load_suites() -> dict[str, Suite]:
    suites = {
        id: parse_suite(id, title, text, (DIRECTORY / f"{id}.jsonl").read_bytes())
        for id, (title, text) in CATALOGUE.items()
    }
    ids = [case.id for suite in suites.values() for case in suite.cases]
    if repeated := {i for i in ids if ids.count(i) > 1}:
        raise ValueError(f"case ids must be unique: {', '.join(sorted(repeated))}")
    return suites
