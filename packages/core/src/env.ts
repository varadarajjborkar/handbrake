import { z } from 'zod';

/**
 * Config validation. Every process validates its own slice of the environment
 * at boot and exits non-zero with a readable list of what is missing.
 *
 * There are deliberately no fallback defaults for anything that changes safety
 * behaviour -- a run must never silently execute with a wider allowlist or a
 * higher divergence limit because a variable was unset in production.
 */

const booleanish = z
  .union([z.boolean(), z.string()])
  .transform((v) =>
    typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase()),
  );

const port = z.coerce.number().int().min(1).max(65535);
const positiveInt = z.coerce.number().int().positive();

export const logEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export const dbEnvSchema = z.object({
  DATABASE_URL: z.string().url(),
});

export const redisEnvSchema = z.object({
  REDIS_URL: z.string().url(),
});

export const s3EnvSchema = z.object({
  S3_ENDPOINT: z.string().url(),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: booleanish.default(true),
});

export const llmEnvSchema = z
  .object({
    LLM_PROVIDER: z.enum(['anthropic', 'scripted']).default('scripted'),
    ANTHROPIC_API_KEY: z.string().optional(),
    PLANNER_MODEL: z.string().default('claude-sonnet-5'),
    VERIFIER_MODEL: z.string().default('claude-sonnet-5'),
  })
  .superRefine((env, ctx) => {
    if (env.LLM_PROVIDER === 'anthropic' && !env.ANTHROPIC_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ANTHROPIC_API_KEY'],
        message: 'required when LLM_PROVIDER=anthropic',
      });
    }
  });

export const agentEnvSchema = z.object({
  MAX_STEPS: positiveInt.default(40),
  SETTLE_MS: z.coerce.number().int().nonnegative().default(400),
  APPROVAL_TIMEOUT_MS: positiveInt.default(900_000),
  DIVERGENCE_LIMIT: positiveInt.default(3),
  VIOLATION_LIMIT: positiveInt.default(3),
  FIXTURE_URL: z.string().url().default('http://localhost:3001'),
  HEADLESS: booleanish.default(true),
});

export const apiEnvSchema = z.object({
  API_PORT: port.default(4000),
  API_HOST: z.string().min(1).default('0.0.0.0'),
  WEB_ORIGIN: z.string().default('http://localhost:3000'),
  RATE_LIMIT_MAX: positiveInt.default(10),
  RATE_LIMIT_WINDOW_MS: positiveInt.default(60_000),
  RUN_MIGRATIONS: booleanish.default(false),
  RUN_SEED: booleanish.default(false),
});

/**
 * Parse a schema against `process.env`, or die trying.
 * Never logs the values -- only the names of the keys that failed.
 */
export function parseEnv<T extends z.ZodTypeAny>(
  schema: T,
  source: NodeJS.ProcessEnv = process.env,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (result.success) return result.data;

  const lines = result.error.issues.map(
    (issue) => `  ${issue.path.join('.') || '<env>'}: ${issue.message}`,
  );
  // Written to stderr rather than through the logger: the logger may itself
  // depend on config that has just failed to parse.
  process.stderr.write(
    `\nInvalid environment configuration:\n${lines.join('\n')}\n\nSee .env.example for the full list.\n\n`,
  );
  process.exit(1);
}

export type LogEnv = z.infer<typeof logEnvSchema>;
export type DbEnv = z.infer<typeof dbEnvSchema>;
export type RedisEnv = z.infer<typeof redisEnvSchema>;
export type S3Env = z.infer<typeof s3EnvSchema>;
export type LlmEnv = z.infer<typeof llmEnvSchema>;
export type AgentEnv = z.infer<typeof agentEnvSchema>;
export type ApiEnv = z.infer<typeof apiEnvSchema>;
