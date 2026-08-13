import { launchBrowser, runLoop } from '@handbrake/agent';
import { nowIso } from '@handbrake/core';
import { Worker, type Job } from 'bullmq';
import { createEventEmitter, RedisApprovalGate } from './bus.js';
import { agentsFor, createContext, RUN_QUEUE, type AppContext } from './context.js';
import { childFor } from './logger.js';
import { startTelemetry } from './otel.js';

/**
 * The run worker.
 *
 * Deliberately a separate process from the API: it owns the Playwright browser,
 * and a browser that runs out of memory or wedges must not take the HTTP
 * surface down with it. It is also the reason runs survive a restart -- the job
 * stays on the queue.
 *
 * Concurrency is 1 per worker process. Chromium is heavy and a run holds it for
 * its whole lifetime, so scaling is horizontal (more worker containers) rather
 * than more jobs per worker.
 */
async function main(): Promise<void> {
  const telemetry = startTelemetry();
  const ctx = await createContext();
  const { logger, env } = ctx;

  const worker = new Worker<{ runId: string }>(RUN_QUEUE, async (job) => processRun(ctx, job), {
    connection: ctx.redis,
    concurrency: 1,
    // A run can legitimately sit paused on a human for a long time; the lock
    // has to outlast that or BullMQ will hand the job to another worker while
    // the first one is still driving a browser.
    lockDuration: env.APPROVAL_TIMEOUT_MS + 120_000,
    stalledInterval: 60_000,
  });

  worker.on('failed', (job, error) => {
    logger.error({ runId: job?.data.runId, error: error.message }, 'run failed');
  });
  worker.on('completed', (job) => {
    logger.info({ runId: job.data.runId }, 'run finished');
  });

  logger.info({ queue: RUN_QUEUE, provider: env.LLM_PROVIDER }, 'worker ready');

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'worker shutting down');
    void (async () => {
      // `close(false)` lets the in-flight run reach a safe point rather than
      // killing a browser mid-checkout.
      await worker.close();
      await telemetry.shutdown();
      await ctx.close();
      process.exit(0);
    })();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

export async function processRun(ctx: AppContext, job: Job<{ runId: string }>): Promise<void> {
  const { runId } = job.data;
  const logger = childFor(ctx.logger, { runId });

  const run = await ctx.store.getRun(runId);
  if (!run) {
    logger.warn({ runId }, 'job references a run that no longer exists');
    return;
  }

  const events = createEventEmitter({ runId, store: ctx.store, redis: ctx.redis });
  const { planner, verifier } = agentsFor(ctx);

  const approvals = new RedisApprovalGate({
    store: ctx.store,
    subscriber: ctx.subscriber.duplicate(),
    timeoutMs: ctx.env.APPROVAL_TIMEOUT_MS,
  });

  const session = await launchBrowser({ headless: ctx.env.HEADLESS });
  const startedAt = Date.now();

  try {
    await ctx.store.updateRun(runId, { status: 'running', startedAt: nowIso() });

    const result = await runLoop({
      page: session.page,
      run: { ...run, status: 'running' },
      policy: ctx.policy,
      planner,
      verifier,
      store: ctx.store,
      events,
      blobs: ctx.blobs,
      approvals,
      logger,
      limits: {
        maxSteps: ctx.env.MAX_STEPS,
        settleMs: ctx.env.SETTLE_MS,
        divergenceLimit: ctx.env.DIVERGENCE_LIMIT,
        violationLimit: ctx.env.VIOLATION_LIMIT,
      },
    });

    const durationMs = Date.now() - startedAt;
    await ctx.store.updateRun(runId, { status: result.status, endedAt: nowIso() });

    if (result.status === 'completed') {
      await events.emit('run.completed', {
        steps: result.steps,
        divergences: result.divergences,
        durationMs,
        summary: result.summary,
      });
    } else {
      await events.emit('run.aborted', { reason: result.summary, status: result.status });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error({ runId, error: message }, 'run threw');
    await ctx.store.updateRun(runId, { status: 'failed', error: message, endedAt: nowIso() });
    await events.emit('run.failed', { error: message, status: 'failed' });
    throw error;
  } finally {
    await session.close();
  }
}

await main();
