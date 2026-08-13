import {
  approvalDecisionRequestSchema,
  createRunRequestSchema,
  listRunsQuerySchema,
  runStreamPath,
  type RunEvent,
} from '@handbrake/core';
import { ApprovalAlreadyResolvedError } from '@handbrake/db';
import type { FastifyInstance, RawServerDefault } from 'fastify';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { approvalChannel, eventChannel, parseEvent } from './bus.js';
import { RUN_QUEUE, readiness, type AppContext } from './context.js';
import type { AppLogger } from './logger.js';

/**
 * The server, pinned to our concrete pino logger rather than Fastify's
 * `FastifyBaseLogger`. Fastify propagates the logger type through every route
 * and hook signature, so once a real instance is handed to it the generic is no
 * longer the default and has to be named here too.
 */
export type App = FastifyInstance<RawServerDefault, IncomingMessage, ServerResponse, AppLogger>;

export async function registerRoutes(app: App, ctx: AppContext): Promise<void> {
  // -------------------------------------------------------------- health ---
  app.get('/health', async () => ({ status: 'ok' }));

  app.get('/ready', async (_request, reply) => {
    const result = await readiness(ctx);
    return reply
      .code(result.ok ? 200 : 503)
      .send({ status: result.ok ? 'ready' : 'degraded', ...result });
  });

  // ---------------------------------------------------------------- runs ---
  app.post('/api/runs', { config: { rateLimit: true } }, async (request, reply) => {
    const parsed = createRunRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_request', issues: parsed.error.issues });
    }

    const body = parsed.data;
    // Default the allowlist to the target's own origin. A run that was never
    // told where it may go is confined to where it started, not set loose.
    const allowedOrigins = body.allowedOrigins ?? [new URL(body.targetUrl).origin];

    const run = await ctx.store.createRun({
      task: body.task,
      targetUrl: body.targetUrl,
      autonomy: body.autonomy,
      providedData: body.providedData,
      allowedOrigins,
      seed: body.seed,
    });

    await ctx.store.appendEvent(run.id, 'run.created', {
      task: run.task,
      targetUrl: run.targetUrl,
    });

    await ctx.queue.add(RUN_QUEUE, { runId: run.id }, { jobId: run.id });

    return reply
      .code(201)
      .header('location', `/api/runs/${run.id}`)
      .send({ run, stream: runStreamPath(run.id) });
  });

  app.get('/api/runs', async (request, reply) => {
    const query = listRunsQuerySchema.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ error: 'invalid_query', issues: query.error.issues });
    }
    const runs = await ctx.store.listRuns(query.data.limit, query.data.status);
    return reply.send({
      runs: runs.map((run) => ({
        ...run,
        durationMs:
          run.startedAt && run.endedAt
            ? new Date(run.endedAt).getTime() - new Date(run.startedAt).getTime()
            : null,
      })),
    });
  });

  app.get<{ Params: { id: string } }>('/api/runs/:id', async (request, reply) => {
    const run = await ctx.store.getRun(request.params.id);
    if (!run) return reply.code(404).send({ error: 'run_not_found' });
    const steps = await ctx.store.listSteps(run.id);
    return reply.send({ run, steps });
  });

  app.get<{ Params: { id: string } }>('/api/runs/:id/history', async (request, reply) => {
    const run = await ctx.store.getRun(request.params.id);
    if (!run) return reply.code(404).send({ error: 'run_not_found' });
    return reply.send({ events: await ctx.store.listEvents(run.id) });
  });

  // ----------------------------------------------------------------- SSE ---
  /**
   * One stream per run. The client sends `Last-Event-ID` on reconnect and gets
   * everything after that sequence replayed from Postgres before the live feed
   * resumes -- so a dropped connection never loses a divergence or, worse, an
   * approval request that the run is still blocked on.
   */
  app.get<{ Params: { id: string }; Querystring: { lastEventId?: string } }>(
    '/api/runs/:id/events',
    async (request, reply) => {
      const runId = request.params.id;
      const run = await ctx.store.getRun(runId);
      if (!run) return reply.code(404).send({ error: 'run_not_found' });

      const headerId = request.headers['last-event-id'];
      const lastSeq = Number(
        (Array.isArray(headerId) ? headerId[0] : headerId) ?? request.query.lastEventId ?? 0,
      );

      reply.raw.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });

      const send = (event: RunEvent): void => {
        reply.raw.write(`id: ${event.id}\n`);
        reply.raw.write(`event: ${event.type}\n`);
        reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
      };

      const seen = new Set<string>();
      for (const event of await ctx.store.listEvents(
        runId,
        Number.isFinite(lastSeq) ? lastSeq : 0,
      )) {
        seen.add(event.id);
        send(event);
      }

      // A dedicated subscriber per stream: ioredis connections in subscriber
      // mode cannot run ordinary commands, so sharing one across concerns is a
      // footgun waiting for the next feature.
      const subscriber = ctx.subscriber.duplicate();
      const channel = eventChannel(runId);

      const onMessage = (incoming: string, raw: string): void => {
        if (incoming !== channel) return;
        const event = parseEvent(raw);
        if (!event || seen.has(event.id)) return;
        seen.add(event.id);
        send(event);
      };

      subscriber.on('message', onMessage);
      await subscriber.subscribe(channel);

      // Comment frames keep proxies from closing an idle stream.
      const heartbeat = setInterval(() => reply.raw.write(': keep-alive\n\n'), 15_000);

      const cleanup = (): void => {
        clearInterval(heartbeat);
        subscriber.off('message', onMessage);
        subscriber.disconnect();
      };
      request.raw.on('close', cleanup);
      reply.raw.on('close', cleanup);

      return reply;
    },
  );

  // ----------------------------------------------------------- approvals ---
  app.get<{ Params: { id: string } }>('/api/runs/:id/approval', async (request, reply) => {
    const approval = await ctx.store.getPendingApproval(request.params.id);
    if (!approval) return reply.code(404).send({ error: 'no_pending_approval' });
    return reply.send({ approval });
  });

  app.post<{ Params: { id: string } }>('/api/approvals/:id', async (request, reply) => {
    const parsed = approvalDecisionRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_request', issues: parsed.error.issues });
    }

    try {
      const approval = await ctx.store.resolveApproval(
        request.params.id,
        parsed.data.decision,
        parsed.data.amendment,
        parsed.data.resolvedBy,
      );

      await ctx.redis.publish(
        approvalChannel(approval.id),
        JSON.stringify({
          decision: approval.decision,
          amendment: approval.amendment,
          resolvedBy: approval.resolvedBy,
        }),
      );

      return reply.send({ approval });
    } catch (error) {
      if (error instanceof ApprovalAlreadyResolvedError) {
        // Two people hitting Approve and Reject at once: the first wins, and
        // the second is told what happened rather than silently overwriting it.
        return reply.code(409).send({
          error: 'already_resolved',
          decision: error.existingDecision,
          message: error.message,
        });
      }
      throw error;
    }
  });

  // --------------------------------------------------------- screenshots ---
  app.get<{ Params: { '*': string } }>('/api/screenshots/*', async (request, reply) => {
    const key = decodeURIComponent(request.params['*']);
    const object = await ctx.blobs.get(key);
    if (!object) return reply.code(404).send({ error: 'screenshot_not_found' });
    return (
      reply
        .header('content-type', object.contentType)
        // Screenshots are immutable evidence, keyed by run and step.
        .header('cache-control', 'public, max-age=31536000, immutable')
        .send(Buffer.from(object.body))
    );
  });

  // -------------------------------------------------------------- policy ---
  /** So the UI can show what is guarded without hard-coding the rule list. */
  app.get('/api/policy', async () => ({
    version: ctx.policy.version,
    rules: ctx.policy.rules.map((rule) => ({
      id: rule.id,
      description: rule.description,
      severity: rule.severity,
      enabled: rule.enabled,
    })),
  }));
}
