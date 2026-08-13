import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { Resource } from '@opentelemetry/resources';
import { BatchSpanProcessor, NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';

/**
 * Tracing.
 *
 * Spans are created unconditionally by the executor and the loop (they use the
 * global tracer, which is a no-op until a provider is registered). Export is
 * opt-in: with no OTLP endpoint configured, nothing is shipped and nothing
 * fails. That keeps `docker compose up` free of a collector dependency while
 * leaving the instrumentation in place for anywhere that has one.
 */
export function startTelemetry(): { shutdown: () => Promise<void> } {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint) {
    return { shutdown: async () => {} };
  }

  const provider = new NodeTracerProvider({
    resource: new Resource({
      [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME ?? 'handbrake',
      [ATTR_SERVICE_VERSION]: '0.1.0',
    }),
    spanProcessors: [
      new BatchSpanProcessor(new OTLPTraceExporter({ url: `${endpoint}/v1/traces` })),
    ],
  });

  provider.register();
  return { shutdown: () => provider.shutdown() };
}
