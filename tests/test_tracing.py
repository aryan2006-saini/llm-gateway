import pytest
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from gateway import tracing


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    monkeypatch.delenv("OTEL_EXPORTER_OTLP_ENDPOINT", raising=False)
    monkeypatch.delenv("OTEL_SERVICE_NAME", raising=False)


@pytest.mark.parametrize("name", [None, "custom"])
def test_spans_reach_the_exporter_with_the_service_name(monkeypatch, name):
    if name:
        monkeypatch.setenv("OTEL_SERVICE_NAME", name)
    exporter = InMemorySpanExporter()
    tracing.setup_tracing(exporter)
    with tracing.get_tracer().start_as_current_span("chat"):
        pass
    (span,) = exporter.get_finished_spans()
    assert span.name == "chat"
    assert span.resource.attributes["service.name"] == (name or "llm-gateway")


def test_otlp_is_used_only_when_an_endpoint_is_set(monkeypatch):
    created = []

    class FakeOTLP(InMemorySpanExporter):
        def __init__(self):
            super().__init__()
            created.append(self)

    monkeypatch.setattr(tracing, "OTLPSpanExporter", FakeOTLP)
    assert tracing.setup_tracing() is None
    assert not created
    assert not tracing.get_tracer().start_span("chat").is_recording()

    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:4318")
    provider = tracing.setup_tracing()
    with tracing.get_tracer().start_as_current_span("chat"):
        pass
    provider.force_flush()
    assert len(created[0].get_finished_spans()) == 1
    provider.shutdown()
