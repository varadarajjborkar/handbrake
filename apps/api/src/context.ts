import { S3BlobStore, createAgents } from '@handbrake/agent';
import { createDb, PgRunStore, pingDb, type DbHandle } from '@handbrake/db';
import {
  loadDefaultPolicy,
  resolveLlmProvider,
  type BlobStore,
  type PolicyDocument,
} from '@handbrake/core';
import { Queue } from 'bullmq';
// ioredis is CJS: under NodeNext the default import resolves to the module
// object rather than the class, so the named export is the one that constructs.
import { Redis } from 'ioredis';
import { loadEnv, type Env } from './env.js';
import { createLogger, type AppLogger } from './logger.js';

export const RUN_QUEUE = 'handbrake.runs';

/**
 * Shared wiring for both entrypoints. Adapters are constructed here and passed
 * down as the ports `@handbrake/core` declares, so nothing below this file
 * knows whether it is talking to Postgres or an in-memory map.
 */
export interface AppContext {
  env: Env;
  logger: AppLogger;
  db: DbHandle;
  store: PgRunStore;
  redis: Redis;
  /** Separate connection: a subscriber connection cannot issue normal commands. */
  subscriber: Redis;
  queue: Queue<{ runId: string }>;
  blobs: BlobStore & { healthy?: () => Promise<boolean> };
  policy: PolicyDocument;
  close(): Promise<void>;
}

export async function createContext(): Promise<AppContext> {
  const env = loadEnv();
  const logger = createLogger(env);

  const db = createDb(env.DATABASE_URL);
  const store = new PgRunStore(db.db);

  // BullMQ requires maxRetriesPerRequest: null on the connection it drives.
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const subscriber = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

  const queue = new Queue<{ runId: string }>(RUN_QUEUE, {
    connection: redis,
    defaultJobOptions: {
      // Runs are long-lived and expensive; a blind retry would re-drive a
      // browser through half a checkout. Failures are surfaced, not retried.
      attempts: 1,
      removeOnComplete: { count: 200 },
      removeOnFail: { count: 200 },
    },
  });

  const blobs = new S3BlobStore(env);
  const policy = loadDefaultPolicy();

  return {
    env,
    logger,
    db,
    store,
    redis,
    subscriber,
    queue,
    blobs,
    policy,
    close: async () => {
      await queue.close().catch(() => {});
      subscriber.disconnect();
      redis.disconnect();
      await db.close().catch(() => {});
    },
  };
}

export async function readiness(ctx: AppContext): Promise<{
  ok: boolean;
  checks: Record<string, boolean>;
}> {
  const [database, redisOk, storage] = await Promise.all([
    pingDb(ctx.db),
    ctx.redis
      .ping()
      .then(() => true)
      .catch(() => false),
    ctx.blobs.healthy?.() ?? Promise.resolve(true),
  ]);

  const checks = { database, redis: redisOk, storage };
  return { ok: Object.values(checks).every(Boolean), checks };
}

/**
 * Build the planner/verifier pair from configuration.
 *
 * The provider is resolved rather than read: with `LLM_PROVIDER` unset, whoever
 * pasted a key into `.env` gets that provider, and with no key at all the run
 * uses the deterministic offline pair. Naming a provider explicitly still wins.
 */
export function agentsFor(ctx: AppContext) {
  const provider = resolveLlmProvider(ctx.env);
  const models =
    provider === 'ollama'
      ? { planner: ctx.env.OLLAMA_PLANNER_MODEL, verifier: ctx.env.OLLAMA_VERIFIER_MODEL }
      : { planner: ctx.env.PLANNER_MODEL, verifier: ctx.env.VERIFIER_MODEL };

  return createAgents({
    provider,
    apiKey: provider === 'ollama' ? ctx.env.OLLAMA_API_KEY : ctx.env.ANTHROPIC_API_KEY,
    plannerModel: models.planner,
    verifierModel: models.verifier,
    logger: ctx.logger,
    ollama: {
      host: ctx.env.OLLAMA_HOST,
      minIntervalMs: ctx.env.OLLAMA_MIN_INTERVAL_MS,
      maxOutputTokens: ctx.env.OLLAMA_MAX_OUTPUT_TOKENS,
      maxRetries: ctx.env.OLLAMA_MAX_RETRIES,
    },
  });
}
