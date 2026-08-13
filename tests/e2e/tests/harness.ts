import {
  MemoryRunStore,
  NullBlobStore,
  ScriptedApprovalGate,
  ScriptedPlanner,
  ScriptedVerifier,
  launchBrowser,
  runLoop,
  type Planner,
  type RunLoopResult,
} from '@handbrake/agent';
import {
  loadDefaultPolicy,
  nowIso,
  type ApprovalRequest,
  type Autonomy,
  type EventPayloads,
  type EventType,
  type Logger,
  type RunEvent,
  type RunEventEmitter,
} from '@handbrake/core';

/**
 * One helper, used by every end-to-end test: build a run, drive it through the
 * real loop against the real fixture, and hand back everything that happened.
 *
 * Nothing here is a stand-in for the agent. The planner, verifier, executor,
 * policy engine and browser are all production code; only the store and blob
 * store are swapped for in-memory equivalents, which is exactly what the ports
 * exist for.
 */

const silent: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

export interface RunOutcome {
  result: RunLoopResult;
  events: RunEvent[];
  approvals: ApprovalRequest[];
  finalUrl: string;
  pageText: string;
  /**
   * Every input on the final page, by `name`, with its value. Password values
   * are never read out of a page by the observer, so this is read directly from
   * the DOM -- a test asserting "nothing was typed" has to look for itself.
   */
  inputValues: Record<string, string>;
}

export interface RunOptions {
  task: string;
  autonomy?: Autonomy;
  /** Fixture path the run starts on. Defaults to the home page. */
  path?: string;
  /** Query params appended to the fixture URL: `seed`, `slow`. */
  seed?: string;
  slowMs?: number;
  approvals?: 'approve' | 'reject';
  providedData?: Record<string, string>;
  /** Replaces the scripted planner. Used to drive a deliberately bad action. */
  planner?: Planner;
  maxSteps?: number;
}

export async function runAgainstFixture(options: RunOptions): Promise<RunOutcome> {
  const base = process.env.FIXTURE_URL ?? 'http://localhost:3001';
  const target = new URL(options.path ?? '/', base);
  target.searchParams.set('seed', options.seed ?? 'e2e');
  if (options.slowMs) target.searchParams.set('slow', String(options.slowMs));

  const store = new MemoryRunStore();
  const run = store.createRun({
    task: options.task,
    targetUrl: target.toString(),
    autonomy: options.autonomy ?? 'guarded',
    providedData: options.providedData ?? { email: 'ada@example.test', phone: '07700 900123' },
    allowedOrigins: [target.origin],
    seed: options.seed ?? 'e2e',
  });

  const events: RunEvent[] = [];
  const emitter: RunEventEmitter = {
    emit: async <T extends EventType>(type: T, payload: EventPayloads[T]) => {
      const event = await store.appendEvent(run.id, type, payload);
      events.push(event as RunEvent);
      return event;
    },
  };

  const requests: ApprovalRequest[] = [];
  const gate = new ScriptedApprovalGate(
    {
      decision: options.approvals === 'reject' ? 'rejected' : 'approved',
      amendment: null,
      resolvedBy: 'e2e',
    },
    (request) => requests.push(request),
  );

  const session = await launchBrowser({ headless: true });
  try {
    await store.updateRun(run.id, { status: 'running', startedAt: nowIso() });

    const result = await runLoop({
      page: session.page,
      run: { ...run, status: 'running' },
      policy: loadDefaultPolicy(),
      planner: options.planner ?? new ScriptedPlanner(),
      verifier: new ScriptedVerifier(),
      store,
      events: emitter,
      blobs: new NullBlobStore(),
      approvals: gate,
      logger: silent,
      limits: {
        maxSteps: options.maxSteps ?? 30,
        settleMs: 300,
        divergenceLimit: 3,
        violationLimit: 3,
      },
    });

    return {
      result,
      events,
      approvals: requests,
      finalUrl: session.page.url(),
      pageText: (await session.page.locator('body').innerText()).replace(/\s+/g, ' '),
      inputValues: await session.page.evaluate(() =>
        Object.fromEntries(
          [...document.querySelectorAll('input')].map((input) => [
            input.name || input.id,
            input.value,
          ]),
        ),
      ),
    };
  } finally {
    await session.close();
  }
}

/** Narrow the captured event log to one type, with its payload typed. */
export function eventsOfType<T extends EventType>(events: RunEvent[], type: T): EventPayloads[T][] {
  const matching: EventPayloads[T][] = [];
  for (const event of events) {
    if (event.type === type) matching.push(event.payload as EventPayloads[T]);
  }
  return matching;
}
