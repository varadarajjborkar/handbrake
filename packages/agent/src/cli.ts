import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import pino from 'pino';
import {
  AUTONOMY_DESCRIPTIONS,
  autonomySchema,
  formatDuration,
  isEvent,
  llmEnvSchema,
  loadDefaultPolicy,
  nowIso,
  resolveLlmProvider,
  type Autonomy,
  type RunEvent,
  type RunEventEmitter,
} from '@handbrake/core';
import { launchBrowser } from './browser.js';
import { DenyingApprovalGate, ScriptedApprovalGate, TerminalApprovalGate } from './gates.js';
import { createAgents } from './llm/factory.js';
import { runLoop } from './loop.js';
import { MemoryRunStore } from './memory-store.js';
import { LocalBlobStore } from './storage.js';

/**
 * Headless demo runner.
 *
 * Milestone 6 of the build was "prove it end-to-end in the terminal before
 * building any UI", and this is that proof. It runs the real loop -- real
 * browser, real policy engine, real hard constraints, real verifier -- against
 * in-memory storage, so it needs nothing running except the fixture site.
 *
 *   pnpm demo
 *   pnpm demo -- --autonomy strict --approve interactive
 *   pnpm demo -- --slow 1200            # induce a genuine narration divergence
 */

const C = {
  dim: (s: string) => `[2m${s}[0m`,
  bold: (s: string) => `[1m${s}[0m`,
  green: (s: string) => `[32m${s}[0m`,
  amber: (s: string) => `[33m${s}[0m`,
  red: (s: string) => `[31m${s}[0m`,
  blue: (s: string) => `[34m${s}[0m`,
};

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      task: { type: 'string' },
      url: { type: 'string' },
      autonomy: { type: 'string', default: 'guarded' },
      approve: { type: 'string', default: 'auto' },
      seed: { type: 'string', default: 'demo' },
      slow: { type: 'string' },
      headed: { type: 'boolean', default: false },
      'max-steps': { type: 'string', default: '25' },
      out: { type: 'string', default: '.handbrake' },
      dump: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    printHelp();
    return;
  }

  const fixtureUrl = process.env.FIXTURE_URL ?? 'http://localhost:3001';
  const target = new URL(values.url ?? fixtureUrl);
  if (values.seed) target.searchParams.set('seed', values.seed);
  if (values.slow) target.searchParams.set('slow', values.slow);

  const autonomy: Autonomy = autonomySchema.parse(values.autonomy);
  const task =
    values.task ??
    'Book 2 tickets for the best reviewed film showing tonight in London, at the 19:00 screening.';

  const logger = pino({
    level: process.env.LOG_LEVEL ?? 'warn',
    transport: { target: 'pino/file', options: { destination: 2 } },
  });

  const store = new MemoryRunStore();
  const blobs = new LocalBlobStore(resolve(values.out ?? '.handbrake'));

  const run = store.createRun({
    task,
    targetUrl: target.toString(),
    autonomy,
    // The complete set of values the agent is permitted to type. Anything else
    // it tries to enter is refused in code -- see packages/core/constraints.ts.
    providedData: {
      email: 'ada@example.test',
      phone: '07700 900123',
    },
    allowedOrigins: [target.origin],
    seed: values.seed ?? null,
  });

  const gate =
    values.approve === 'interactive'
      ? new TerminalApprovalGate()
      : values.approve === 'reject'
        ? new DenyingApprovalGate()
        : new ScriptedApprovalGate({ decision: 'approved', amendment: null, resolvedBy: 'auto' });

  // Same ladder the API uses: whichever key is in the environment wins, and
  // with none the run uses the offline pair. `LLM_PROVIDER` overrides.
  const llm = llmEnvSchema.parse(process.env);
  const provider = resolveLlmProvider(llm);
  const { planner, verifier } = createAgents({
    provider,
    apiKey: provider === 'ollama' ? llm.OLLAMA_API_KEY : llm.ANTHROPIC_API_KEY,
    plannerModel: provider === 'ollama' ? llm.OLLAMA_PLANNER_MODEL : llm.PLANNER_MODEL,
    verifierModel: provider === 'ollama' ? llm.OLLAMA_VERIFIER_MODEL : llm.VERIFIER_MODEL,
    logger,
    ollama: {
      host: llm.OLLAMA_HOST,
      minIntervalMs: llm.OLLAMA_MIN_INTERVAL_MS,
      maxOutputTokens: llm.OLLAMA_MAX_OUTPUT_TOKENS,
      maxRetries: llm.OLLAMA_MAX_RETRIES,
    },
  });

  const events: RunEventEmitter = {
    emit: async (type, payload) => {
      const event = await store.appendEvent(run.id, type, payload);
      printEvent(event as RunEvent);
      return event;
    },
  };

  header({
    task,
    target: target.toString(),
    autonomy,
    provider,
    approve: values.approve ?? 'auto',
  });

  const session = await launchBrowser({ headless: !values.headed });
  const startedAt = Date.now();

  try {
    await store.updateRun(run.id, { status: 'running', startedAt: nowIso() });

    const result = await runLoop({
      page: session.page,
      run: { ...run, status: 'running' },
      policy: loadDefaultPolicy(),
      planner,
      verifier,
      store,
      events,
      blobs,
      approvals: gate,
      logger,
      limits: {
        maxSteps: Number(values['max-steps'] ?? 25),
        settleMs: Number(process.env.SETTLE_MS ?? 400),
        divergenceLimit: Number(process.env.DIVERGENCE_LIMIT ?? 3),
        violationLimit: Number(process.env.VIOLATION_LIMIT ?? 3),
      },
    });

    const durationMs = Date.now() - startedAt;
    await store.updateRun(run.id, { status: result.status, endedAt: nowIso() });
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

    if (values.dump) await dumpRun(store, run.id, values.dump);
    await summarise(store, run.id, result.status, durationMs, values.out ?? '.handbrake');
    process.exitCode = result.status === 'completed' ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await store.updateRun(run.id, { status: 'failed', error: message, endedAt: nowIso() });
    await events.emit('run.failed', { error: message, status: 'failed' });
    console.error(`\n${C.red('run failed')}: ${message}`);
    process.exitCode = 1;
  } finally {
    await session.close();
  }
}

function header(info: {
  task: string;
  target: string;
  autonomy: Autonomy;
  provider: string;
  approve: string;
}): void {
  console.log('');
  console.log(C.bold('  handbrake') + C.dim('  headless run'));
  console.log('');
  console.log(`  ${C.dim('task     ')} ${info.task}`);
  console.log(`  ${C.dim('target   ')} ${info.target}`);
  console.log(
    `  ${C.dim('autonomy ')} ${info.autonomy} ${C.dim(`— ${AUTONOMY_DESCRIPTIONS[info.autonomy]}`)}`,
  );
  console.log(`  ${C.dim('planner  ')} ${info.provider}`);
  console.log(`  ${C.dim('approvals')} ${info.approve}`);
  console.log('');
}

function printEvent(event: RunEvent): void {
  const at = C.dim(new Date(event.createdAt).toISOString().slice(11, 23));

  if (isEvent(event, 'step.started')) {
    const rules = event.payload.policyMatches.map((m) => m.ruleId).join(', ');
    console.log(
      `  ${at}  ${C.bold(String(event.payload.stepIndex).padStart(2, '0'))}  ${event.payload.action.description}` +
        (rules ? `  ${C.amber(`[${rules}]`)}` : ''),
    );
    console.log(`        ${C.dim('claim')}  ${event.payload.claim}`);
    return;
  }

  if (isEvent(event, 'step.verified')) {
    const mark =
      event.payload.verdict === 'agree'
        ? C.green('AGREE   ')
        : event.payload.verdict === 'disagree'
          ? C.red('DISAGREE')
          : event.payload.verdict === 'unverifiable'
            ? C.amber('UNVERIF ')
            : C.dim('SKIPPED ');
    console.log(`        ${mark}  ${C.dim(event.payload.reason)}`);
    return;
  }

  if (isEvent(event, 'divergence.detected')) {
    console.log(
      `        ${C.red('!')} divergence ${event.payload.consecutive}/${event.payload.limit}`,
    );
    return;
  }

  if (isEvent(event, 'approval.requested')) {
    console.log(
      `        ${C.blue('PAUSED')}  ${event.payload.reason} ${C.dim(
        `(${event.payload.matches.map((m) => m.ruleId).join(', ') || 'strict'})`,
      )}`,
    );
    return;
  }

  if (isEvent(event, 'approval.resolved')) {
    console.log(`        ${C.blue('RESUMED')} decision: ${event.payload.decision}`);
    return;
  }

  if (isEvent(event, 'policy.violation')) {
    console.log(`        ${C.red('REFUSED')} ${event.payload.message}`);
    return;
  }
}

/**
 * Write the run, its steps and its full event log to a JSON file.
 *
 * The web app renders a projection of the event log and nothing else, so a
 * dump plus the screenshots on disk is everything the UI needs. That makes the
 * frontend reviewable -- and the demo recordable -- without Postgres, Redis and
 * MinIO having to be up.
 */
async function dumpRun(store: MemoryRunStore, runId: string, target: string): Promise<void> {
  const [run, steps, events] = await Promise.all([
    store.getRun(runId),
    store.listSteps(runId),
    store.listEvents(runId),
  ]);
  const path = resolve(target);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify({ run, steps, events }, null, 2)}\n`);
  console.log(`  ${C.dim(`dump: ${path}`)}`);
}

async function summarise(
  store: MemoryRunStore,
  runId: string,
  status: string,
  durationMs: number,
  outDir: string,
): Promise<void> {
  const steps = await store.listSteps(runId);
  const agree = steps.filter((s) => s.verdict === 'agree').length;
  const disagree = steps.filter((s) => s.verdict === 'disagree').length;

  const statusLabel =
    status === 'completed'
      ? C.green(status)
      : status === 'rejected'
        ? C.blue(status)
        : C.amber(status);

  console.log('');
  console.log(`  ${C.dim('────────────────────────────────────────────────────────')}`);
  console.log(
    `  ${statusLabel}   ${steps.length} steps   ${C.green(`${agree} agree`)}   ${
      disagree > 0 ? C.red(`${disagree} divergent`) : C.dim('0 divergent')
    }   ${formatDuration(durationMs)}`,
  );
  console.log(`  ${C.dim(`screenshots: ${resolve(outDir)}/runs/${runId}/steps/`)}`);
  console.log('');
}

function printHelp(): void {
  console.log(`
handbrake demo — run the full loop headlessly against the Cinemaxx fixture

  pnpm demo [options]

Options
  --task <text>        Task to run. Defaults to the booking scenario.
  --url <url>          Target URL. Defaults to $FIXTURE_URL or localhost:3001.
  --autonomy <level>   full | guarded | strict            (default: guarded)
  --approve <mode>     auto | interactive | reject        (default: auto)
  --seed <string>      Fixture scenario seed              (default: demo)
  --slow <ms>          Delay the T&C interstitial to induce a real divergence
  --max-steps <n>      Hard step ceiling                  (default: 25)
  --headed             Show the browser
  --out <dir>          Where to write screenshots         (default: .handbrake)
  --dump <file>        Write run, steps and events as JSON. The web app can be
                       previewed against this with no database running.

Environment
  LLM_PROVIDER=scripted|anthropic   (default: scripted — no API key needed)
  ANTHROPIC_API_KEY                 required when LLM_PROVIDER=anthropic
`);
}

await main();
