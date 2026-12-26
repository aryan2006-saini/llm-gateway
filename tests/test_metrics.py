import pytest

from gateway.metrics import Metrics


@pytest.fixture
def metrics():
    return Metrics()


def value(metrics, name, **labels):
    return metrics.registry.get_sample_value(f"llm_gateway_{name}", labels)


def test_refusals_are_counted_but_not_timed(metrics):
    metrics.request("search", "fast", 200, 1.5)
    metrics.request("search", "fast", 429, 0.001)
    assert value(metrics, "requests_total", team="search", model="fast", status="429") == 1
    assert value(metrics, "request_duration_seconds_count", team="search", model="fast") == 1


def test_usage_cost_and_budget(metrics):
    metrics.tokens("search", "openai", "gpt", 100, 20)
    metrics.cost("search", "openai", "gpt", 1_500_000)
    metrics.budget("search", 0.0015, 5)
    labels = {"team": "search", "provider": "openai", "model": "gpt"}
    assert value(metrics, "tokens_total", **labels, direction="input") == 100
    assert value(metrics, "tokens_total", **labels, direction="output") == 20
    assert value(metrics, "cost_usd_total", **labels) == pytest.approx(0.0015)
    assert value(metrics, "budget_limit_usd", team="search") == 5


def test_attempts_start_every_outcome_at_zero(metrics):
    metrics.attempt("openai", "gpt", "ok", 0.4)
    metrics.attempt("openai", "gpt", "circuit_open", 0)
    labels = {"provider": "openai", "model": "gpt"}
    assert value(metrics, "attempts_total", **labels, outcome="timeout") == 0
    assert value(metrics, "attempts_total", **labels, outcome="circuit_open") == 1
    assert value(metrics, "attempt_duration_seconds_count", **labels) == 1
    with pytest.raises(ValueError):
        metrics.attempt("openai", "gpt", "exploded", 0)


def test_inflight_recovers_after_an_error(metrics):
    with pytest.raises(RuntimeError), metrics.inflight("search"):
        assert value(metrics, "inflight_requests", team="search") == 1
        raise RuntimeError
    assert value(metrics, "inflight_requests", team="search") == 0


def test_render(metrics):
    metrics.rejection("search", "budget")
    metrics.first_token("openai", "gpt", 0.2)
    metrics.failover("openai", "anthropic")
    metrics.circuit("openai", "open")
    body, content_type = metrics.render()
    assert content_type.startswith("text/plain")
    assert b'llm_gateway_circuit_state{provider="openai"} 2.0' in body
    assert b'llm_gateway_rejections_total{reason="budget",team="search"} 1.0' in body
    assert b'from_provider="openai",to_provider="anthropic"' in body
