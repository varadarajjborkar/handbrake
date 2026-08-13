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

/**
 * Which planner/verifier pair to build.
 *
 * `auto` is the default and resolves down a ladder: whichever key is present
 * wins, Anthropic first. Pasting one key into `.env` is the whole configuration
 * step -- there is nothing else to set and no combination that fails to boot.
 * Naming a provider explicitly overrides the ladder and then its key is
 * required, because "I asked for Anthropic and silently got something else" is
 * a worse outcome than refusing to start.
 */
export const llmProviderSchema = z.enum(['auto', 'anthropic', 'ollama', 'scripted']);
export type LlmProvider = z.infer<typeof llmProviderSchema>;
/** What `auto` can actually resolve to. */
export type ResolvedLlmProvider = Exclude<LlmProvider, 'auto'>;

export const llmEnvSchema = z
  .object({
    LLM_PROVIDER: llmProviderSchema.default('auto'),

    ANTHROPIC_API_KEY: z.string().optional(),
    PLANNER_MODEL: z.string().default('claude-opus-5'),
    VERIFIER_MODEL: z.string().default('claude-opus-5'),

    /** Ollama Cloud. Create a key at ollama.com/settings/keys. */
    OLLAMA_API_KEY: z.string().optional(),
    OLLAMA_HOST: z.string().url().default('https://ollama.com'),
    /**
     * The planner never sees a screenshot, so a text-only model is fine here.
     * The verifier does, so its default is a vision model -- see ollama.ts,
     * which refuses to quietly drop the screenshot.
     */
    OLLAMA_PLANNER_MODEL: z.string().default('gpt-oss:120b-cloud'),
    OLLAMA_VERIFIER_MODEL: z.string().default('qwen3.5:cloud'),
    /**
     * Consumption controls. Ollama Cloud meters by session and by week, and a
     * run makes two calls per step, so a wedged loop is a quota event rather
     * than a slow afternoon. The floor spaces requests out; the cap bounds a
     * single response.
     */
    OLLAMA_MIN_INTERVAL_MS: z.coerce.number().int().nonnegative().default(600),
    OLLAMA_MAX_OUTPUT_TOKENS: positiveInt.default(700),
    OLLAMA_MAX_RETRIES: z.coerce.number().int().nonnegative().max(5).default(3),
  })
  .superRefine((env, ctx) => {
    const required: Partial<Record<LlmProvider, 'ANTHROPIC_API_KEY' | 'OLLAMA_API_KEY'>> = {
      anthropic: 'ANTHROPIC_API_KEY',
      ollama: 'OLLAMA_API_KEY',
    };
    const key = required[env.LLM_PROVIDER];
    if (key && !env[key]) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `required when LLM_PROVIDER=${env.LLM_PROVIDER}. Leave LLM_PROVIDER unset to pick whichever key is present.`,
      });
    }
  });

/**
 * Walk the ladder. Pure, so both entrypoints and the tests agree on it.
 *
 * Anthropic sits above Ollama deliberately: the verifier is the product, and
 * the models it was designed and prompt-tuned against are the Claude ones. An
 * Ollama key is the fallback, not a peer.
 */
export function resolveLlmProvider(env: {
  LLM_PROVIDER: LlmProvider;
  ANTHROPIC_API_KEY?: string | undefined;
  OLLAMA_API_KEY?: string | undefined;
}): ResolvedLlmProvider {
  if (env.LLM_PROVIDER !== 'auto') return env.LLM_PROVIDER;
  if (env.ANTHROPIC_API_KEY) return 'anthropic';
  if (env.OLLAMA_API_KEY) return 'ollama';
  // No key anywhere: the deterministic offline pair, which is what makes
  // `docker compose up` and CI work with no account at all.
  return 'scripted';
}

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
