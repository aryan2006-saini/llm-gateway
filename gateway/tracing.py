"""OpenTelemetry tracing. Spans carry metadata only: never put prompts or completions in them,
including through recorded exceptions that quote an upstream response."""

from __future__ import annotations

import os

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import SERVICE_NAME, Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor, SimpleSpanProcessor, SpanExporter

_provider: trace.TracerProvider | None = None


def setup_tracing(exporter: SpanExporter | None = None) -> TracerProvider | None:
    """Export over OTLP/HTTP if OTEL_EXPORTER_OTLP_ENDPOINT is set, or to the given exporter.

    Without either, tracing is off: no span is built and this returns None.
    """
    global _provider
    if exporter is None and not os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
        _provider = trace.NoOpTracerProvider()
        return None
    name = os.environ.get("OTEL_SERVICE_NAME") or "llm-gateway"
    provider = TracerProvider(resource=Resource.create({SERVICE_NAME: name}))
    if exporter:
        provider.add_span_processor(SimpleSpanProcessor(exporter))
    else:
        provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))

    # OpenTelemetry accepts a global provider only once, so later calls (tests) rely on _provider.
    if not isinstance(trace.get_tracer_provider(), TracerProvider):
        trace.set_tracer_provider(provider)
    _provider = provider
    return provider


def get_tracer() -> trace.Tracer:
    return (_provider or trace.get_tracer_provider()).get_tracer("gateway")
