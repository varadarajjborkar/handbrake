import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { runMigrations } from '@handbrake/db';
import Fastify, { type FastifyError } from 'fastify';
import { corsOrigins } from './env.js';
import { createContext, type AppContext } from './context.js';
import { registerRoutes, type App } from './routes.js';
import { seedDemoRuns } from './seed.js';
import { startTelemetry } from './otel.js';

async function main(): Promise<void> {
  const telemetry = startTelemetry();
  const ctx = await createContext();
  const { env, logger } = ctx;

  // Migrations run on boot so `docker compose up` needs no manual step.
  // Drizzle's migrator takes an advisory lock, so api and worker racing is safe.
  if (env.RUN_MIGRATIONS) {
    logger.info({}, 'applying migrations');
    await runMigrations(ctx.db);
  }

  const app = Fastify({
    loggerInstance: logger,
    disableRequestLogging: false,
    // SSE responses are long-lived; the default 0 means "no timeout", which is
    // what we want, but it is stated here so nobody "fixes" it later.
    connectionTimeout: 0,
    requestTimeout: 0,
  });

  await app.register(cors, {
    origin: corsOrigins(env),
    credentials: false,
  });

  /**
   * Rate limit on run creation specifically. A run is an expensive object -- it
   * takes a browser, a queue slot and a stream of model calls -- so the limit
   * is on creating them, not on reading them back.
   */
  await app.register(rateLimit, {
    global: false,
    max: env.RATE_LIMIT_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW_MS,
    keyGenerator: (request) => request.ip,
  });

  await registerRoutes(app, ctx);

  // Fastify 5 types the error as `unknown` unless the handler says otherwise.
  app.setErrorHandler((error: FastifyError, request, reply) => {
    request.log.error({ err: error }, 'request failed');
    const status = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    return reply.code(status).send({
      error: status === 500 ? 'internal_error' : (error.code ?? 'request_failed'),
      message: status === 500 ? 'Something went wrong.' : error.message,
    });
  });

  await app.listen({ port: env.API_PORT, host: env.API_HOST });
  logger.info({ port: env.API_PORT }, 'api listening');

  /**
   * Seeding happens after the server is listening, in the background.
   *
   * The seed drives three real runs through a real browser against the fixture,
   * which takes tens of seconds. Blocking the health check on that would mean
   * `docker compose up` looks broken while it works. So the API comes up
   * immediately and the dashboard fills in.
   */
  if (env.RUN_SEED) {
    void seedDemoRuns(ctx).catch((error: unknown) => {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        'demo seed did not complete; the dashboard will start empty',
      );
    });
  }

  installShutdownHandlers(app, ctx, telemetry);
}

/**
 * SIGTERM drains in flight work and marks anything still open as aborted.
 *
 * A run left in `running` after the process dies is a lie in the audit trail --
 * it says work is happening when nothing is. Marking it `aborted` on the way
 * out is the honest record.
 */
function installShutdownHandlers(
  app: App,
  ctx: AppContext,
  telemetry: { shutdown: () => Promise<void> },
): void {
  let shuttingDown = false;

  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    ctx.logger.info({ signal }, 'shutting down');

    void (async () => {
      try {
        await app.close();
        const abandoned = await ctx.store.abandonRunningRuns(
          `the API shut down (${signal}) while this run was in flight`,
        );
        if (abandoned.length > 0) {
          ctx.logger.warn({ count: abandoned.length }, 'marked in-flight runs aborted');
        }
        await telemetry.shutdown();
        await ctx.close();
        process.exit(0);
      } catch (error) {
        ctx.logger.error(
          { error: error instanceof Error ? error.message : String(error) },
          'shutdown failed',
        );
        process.exit(1);
      }
    })();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

await main();
