"""Loads and validates the YAML config."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
from typing import Annotated, Literal

import yaml
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from gateway.types import NANO_PER_USD, LongPrompt, Target


EMPTY_KEY_SHA256 = hashlib.sha256(b"").hexdigest()


def _not_empty_key(digest: str) -> str:
    # What shasum prints when the shell variable was not set. It would let everyone in.
    if digest == EMPTY_KEY_SHA256:
        raise ValueError("is the hash of an empty key")
    return digest


KeyHash = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$"), AfterValidator(_not_empty_key)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ProviderConfig(Strict):
    type: Literal["openai", "anthropic", "ollama"]
    base_url: str
    api_key_env: str | None = None
    timeout_seconds: float = Field(default=60, gt=0)

    @property
    def api_key(self) -> str | None:
        return os.environ.get(self.api_key_env) if self.api_key_env else None

    @property
    def ready(self) -> bool:
        return not self.api_key_env or bool((self.api_key or "").strip())


class LongPromptConfig(Strict):
    above_tokens: int = Field(gt=0)
    input_usd_per_mtok: float = Field(ge=0)
    output_usd_per_mtok: float = Field(ge=0)


class TargetConfig(Strict):
    provider: str
    model: str
    input_usd_per_mtok: float = Field(default=0, ge=0)
    output_usd_per_mtok: float = Field(default=0, ge=0)
    long_prompt: LongPromptConfig | None = None

    def to_target(self) -> Target:
        fields = self.model_dump(exclude={"long_prompt"})
        tier = LongPrompt(**self.long_prompt.model_dump()) if self.long_prompt else None
        return Target(**fields, long_prompt=tier)


class TeamConfig(Strict):
    name: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]*$")
    api_key_sha256: KeyHash
    monthly_budget_usd: float = Field(ge=0)
    requests_per_minute: int = Field(gt=0)
    tokens_per_minute: int = Field(gt=0)
    models: list[str] = ["*"]

    @property
    def budget_nano(self) -> int:
        return round(self.monthly_budget_usd * NANO_PER_USD)

    def allows(self, model: str) -> bool:
        return "*" in self.models or model in self.models


class RoutingConfig(Strict):
    retries_per_target: int = Field(default=1, ge=0)
    backoff_seconds: float = Field(default=0.2, ge=0)
    breaker_failures: int = Field(default=5, gt=0)
    breaker_cooldown_seconds: float = Field(default=30, gt=0)


class EvalsConfig(Strict):
    team: str  # pays for the runs, and its models are the ones that can be tested
    simulated: bool = False  # the providers are mocks, so scores say nothing about real models
    concurrency: int = Field(default=4, ge=1, le=32)
    max_repeats: int = Field(default=5, ge=1, le=20)
    max_budget_usd: float = Field(default=5, gt=0, allow_inf_nan=False)


class GatewayConfig(Strict):
    redis_url: str = "redis://localhost:6379/0"
    default_max_tokens: int = Field(default=1024, gt=0)
    admin_key_sha256: KeyHash | None = None  # without it the admin API and console are off
    routing: RoutingConfig = RoutingConfig()
    providers: dict[str, ProviderConfig]
    models: dict[str, list[TargetConfig]]
    teams: list[TeamConfig]
    evals: EvalsConfig | None = None  # without it the evaluation lab is off

    @model_validator(mode="after")
    def check_references(self) -> GatewayConfig:
        for alias, targets in self.models.items():
            if not targets:
                raise ValueError(f"model {alias!r} has no targets")
            for t in targets:
                if t.provider not in self.providers:
                    raise ValueError(f"model {alias!r} uses unknown provider {t.provider!r}")
        for attr in ("name", "api_key_sha256"):
            values = [getattr(t, attr) for t in self.teams]
            if len(set(values)) != len(values):
                raise ValueError(f"teams must have unique {attr}")
        if any(t.api_key_sha256 == self.admin_key_sha256 for t in self.teams):
            raise ValueError("admin_key_sha256 must differ from every team's key")
        for team in self.teams:
            for model in team.models:
                if model != "*" and model not in self.models:
                    raise ValueError(f"team {team.name!r} allows unknown model {model!r}")
        if self.evals:
            team = next((t for t in self.teams if t.name == self.evals.team), None)
            if team is None:
                raise ValueError(f"evals.team {self.evals.team!r} is not a team")
            if not any(team.allows(alias) for alias in self.models):
                raise ValueError(f"evals.team {self.evals.team!r} may not use any model")
        return self


def load_config(path: str | Path) -> GatewayConfig:
    config = GatewayConfig.model_validate(yaml.safe_load(Path(path).read_text()))
    if url := os.environ.get("REDIS_URL"):
        config.redis_url = url
    return config
