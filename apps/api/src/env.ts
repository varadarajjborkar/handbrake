import {
  agentEnvSchema,
  apiEnvSchema,
  dbEnvSchema,
  llmEnvSchema,
  logEnvSchema,
  parseEnv,
  redisEnvSchema,
  s3EnvSchema,
} from '@handbrake/core';
import { z } from 'zod';

/**
 * Both entrypoints validate the whole configuration, not just the slice they
 * use. The API process never opens a browser, but it still checks the agent
 * settings -- because a misconfigured worker that only fails when the first run
 * is dequeued is a much worse failure than one that fails at boot.
 */
const schema = z.intersection(
  z.intersection(
    z.intersection(logEnvSchema, dbEnvSchema),
    z.intersection(redisEnvSchema, s3EnvSchema),
  ),
  z.intersection(z.intersection(apiEnvSchema, agentEnvSchema), llmEnvSchema),
);

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

export function loadEnv(): Env {
  cached ??= parseEnv(schema);
  return cached;
}

/** Origins the browser app is allowed to call the API from. */
export function corsOrigins(env: Env): string[] {
  return env.WEB_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}
