import pino from 'pino';
import type { Logger } from '@handbrake/core';
import type { Env } from './env.js';

/**
 * Structured logs, with the run id on every line so a single run can be pulled
 * out of an interleaved worker log.
 *
 * `redact` is not decoration: `providedData` holds the only values the agent is
 * permitted to type, and an audit tool that leaks them into stdout would be
 * undermining its own premise.
 */
/**
 * The concrete logger. It satisfies the core `Logger` port, but the full pino
 * type is kept because Fastify wants a `FastifyBaseLogger` (fatal/trace/level/
 * silent/child), which the narrow port does not describe.
 */
export type AppLogger = Logger & pino.Logger;

export function createLogger(env: Env): AppLogger {
  return pino({
    level: env.LOG_LEVEL,
    redact: {
      paths: [
        'providedData',
        'provided_data',
        '*.providedData',
        '*.provided_data',
        'req.headers.authorization',
        'req.headers["x-api-key"]',
      ],
      censor: '[redacted]',
    },
    base: { service: process.env.OTEL_SERVICE_NAME ?? 'handbrake' },
  });
}

/** A logger bound to one run, so an interleaved worker log can be untangled. */
export function childFor(logger: AppLogger, bindings: Record<string, unknown>): AppLogger {
  return logger.child(bindings);
}
