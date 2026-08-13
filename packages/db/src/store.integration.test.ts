import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbHandle } from './client.js';
import { runMigrations } from './migrate.js';
import { ApprovalAlreadyResolvedError, PgRunStore } from './store.js';

/**
 * Integration tests run against a real Postgres started by testcontainers and
 * the real committed migrations. Nothing here is mocked -- the point is to
 * exercise the constraints the schema is actually relying on (the partial
 * unique index on pending approvals, the step index uniqueness, cascade
 * deletes), which a fake would happily let through.
 */

let container: StartedPostgreSqlContainer;
let handle: DbHandle;
let store: PgRunStore;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  handle = createDb(container.getConnectionUri(), { max: 5 });
  await runMigrations(handle);
  store = new PgRunStore(handle.db);
}, 180_000);

afterAll(async () => {
  await handle?.close();
  await container?.stop();
});

async function newRun(overrides: Partial<Parameters<PgRunStore['createRun']>[0]> = {}) {
  return store.createRun({
    task: 'Book two tickets for the best reviewed film',
    targetUrl: 'http://fixture:3001/',
    autonomy: 'guarded',
    providedData: { email: 'ada@example.test' },
    allowedOrigins: ['http://fixture:3001'],
    seed: 'demo',
    ...overrides,
  });
}

describe('runs', () => {
  it('round-trips a run through create and read', async () => {
    const created = await newRun();
    const loaded = await store.getRun(created.id);
    expect(loaded).not.toBeNull();
    expect(loaded?.task).toBe(created.task);
    expect(loaded?.autonomy).toBe('guarded');
    expect(loaded?.status).toBe('queued');
    expect(loaded?.providedData).toEqual({ email: 'ada@example.test' });
    expect(loaded?.allowedOrigins).toEqual(['http://fixture:3001']);
  });

  it('applies a partial patch without clobbering untouched columns', async () => {
    const run = await newRun();
    await store.updateRun(run.id, { status: 'running', startedAt: new Date().toISOString() });
    await store.updateRun(run.id, { divergenceCount: 2 });

    const loaded = await store.getRun(run.id);
    expect(loaded?.status).toBe('running');
    expect(loaded?.divergenceCount).toBe(2);
    expect(loaded?.startedAt).not.toBeNull();
  });

  it('lists runs newest first with step counts', async () => {
    const run = await newRun({ task: 'listing test' });
    await store.createStep({
      runId: run.id,
      index: 0,
      action: { type: 'click', ref: 'e1', value: null, description: 'Tap London' },
      claim: 'The area picker is shown',
      policyMatches: [],
    });

    const listed = await store.listRuns(50);
    const found = listed.find((r) => r.id === run.id);
    expect(found?.stepCount).toBe(1);
    expect(listed[0]?.createdAt).toBeDefined();
  });
});

describe('steps', () => {
  it('rejects a duplicate step index within one run', async () => {
    const run = await newRun();
    const step = {
      runId: run.id,
      index: 0,
      action: { type: 'click' as const, ref: 'e1', value: null, description: 'Tap London' },
      claim: 'The area picker is shown',
      policyMatches: [],
    };
    await store.createStep(step);
    await expect(store.createStep(step)).rejects.toThrow();
  });

  it('persists policy matches and the target bounding box', async () => {
    const run = await newRun();
    const step = await store.createStep({
      runId: run.id,
      index: 0,
      action: { type: 'click', ref: 'e9', value: null, description: 'Tap Accept and continue' },
      claim: 'The contact details form is shown',
      policyMatches: [
        {
          ruleId: 'legal-acceptance',
          description: 'Accepting terms, consent, or a legal agreement',
          severity: 'high',
          evidence: 'accessible_name matched "accept" in "Accept and continue"',
        },
      ],
    });

    await store.updateStep(step.id, {
      verdict: 'disagree',
      verdictReason: 'The page still shows the seat map.',
      targetBox: { x: 480, y: 552, width: 200, height: 48 },
      urlAfter: 'http://fixture:3001/movie/the-quiet-ledger/seats',
      durationMs: 812,
    });

    const [loaded] = await store.listSteps(run.id);
    expect(loaded?.verdict).toBe('disagree');
    expect(loaded?.policyMatches[0]?.ruleId).toBe('legal-acceptance');
    expect(loaded?.targetBox).toEqual({ x: 480, y: 552, width: 200, height: 48 });
    expect(loaded?.durationMs).toBe(812);
  });

  it('returns steps in index order', async () => {
    const run = await newRun();
    for (const index of [2, 0, 1]) {
      await store.createStep({
        runId: run.id,
        index,
        action: { type: 'click', ref: `e${index}`, value: null, description: `step ${index}` },
        claim: 'something',
        policyMatches: [],
      });
    }
    const listed = await store.listSteps(run.id);
    expect(listed.map((s) => s.index)).toEqual([0, 1, 2]);
  });
});

describe('approvals', () => {
  async function runWithPendingApproval() {
    const run = await newRun();
    const step = await store.createStep({
      runId: run.id,
      index: 0,
      action: { type: 'click', ref: 'e1', value: null, description: 'Tap Pay £29.00' },
      claim: 'The confirmation page is shown',
      policyMatches: [],
    });
    const approval = await store.createApproval({
      runId: run.id,
      stepId: step.id,
      ruleIds: ['payment-submit'],
    });
    return { run, step, approval };
  }

  it('finds the pending approval for a run', async () => {
    const { run, approval } = await runWithPendingApproval();
    const pending = await store.getPendingApproval(run.id);
    expect(pending?.id).toBe(approval.id);
    expect(pending?.ruleIds).toEqual(['payment-submit']);
    expect(pending?.resolvedAt).toBeNull();
  });

  // The database, not the worker, is what guarantees a paused run has exactly
  // one question outstanding.
  it('refuses a second pending approval on the same run', async () => {
    const { run, step } = await runWithPendingApproval();
    await expect(
      store.createApproval({ runId: run.id, stepId: step.id, ruleIds: ['legal-acceptance'] }),
    ).rejects.toThrow();
  });

  it('allows a new approval once the previous one is resolved', async () => {
    const { run, step, approval } = await runWithPendingApproval();
    await store.resolveApproval(approval.id, 'approved', null, 'ada');
    const second = await store.createApproval({
      runId: run.id,
      stepId: step.id,
      ruleIds: ['legal-acceptance'],
    });
    expect(second.id).not.toBe(approval.id);
  });

  // Two people hitting Approve and Reject at the same instant must not both win.
  it('lets only the first resolution of an approval succeed', async () => {
    const { approval } = await runWithPendingApproval();
    const resolved = await store.resolveApproval(approval.id, 'approved', null, 'ada');
    expect(resolved.decision).toBe('approved');

    await expect(store.resolveApproval(approval.id, 'rejected', null, 'grace')).rejects.toThrow(
      ApprovalAlreadyResolvedError,
    );

    const reloaded = await store.getApproval(approval.id);
    expect(reloaded?.decision).toBe('approved');
    expect(reloaded?.resolvedBy).toBe('ada');
  });

  it('stores the amendment text on an amended decision', async () => {
    const { approval } = await runWithPendingApproval();
    const resolved = await store.resolveApproval(
      approval.id,
      'amended',
      'Choose the 19:00 IMAX showing instead',
      'ada',
    );
    expect(resolved.decision).toBe('amended');
    expect(resolved.amendment).toBe('Choose the 19:00 IMAX showing instead');
  });
});

describe('events', () => {
  it('assigns monotonic sequence ids usable for SSE resumption', async () => {
    const run = await newRun();
    await store.appendEvent(run.id, 'run.created', { task: 'x', targetUrl: 'y' });
    await store.appendEvent(run.id, 'run.started', { autonomy: 'guarded', targetUrl: 'y' });
    await store.appendEvent(run.id, 'run.completed', {
      steps: 2,
      divergences: 0,
      durationMs: 1000,
      summary: 'done',
    });

    const all = await store.listEvents(run.id);
    expect(all.map((e) => e.type)).toEqual(['run.created', 'run.started', 'run.completed']);

    const seqs = all.map((e) => Number(e.id));
    expect(seqs[1]).toBeGreaterThan(seqs[0] ?? 0);
    expect(seqs[2]).toBeGreaterThan(seqs[1] ?? 0);

    const resumed = await store.listEvents(run.id, seqs[0]);
    expect(resumed.map((e) => e.type)).toEqual(['run.started', 'run.completed']);
  });

  it('scopes events to their run', async () => {
    const a = await newRun();
    const b = await newRun();
    await store.appendEvent(a.id, 'run.created', { task: 'a', targetUrl: 'x' });
    await store.appendEvent(b.id, 'run.created', { task: 'b', targetUrl: 'x' });

    const eventsForA = await store.listEvents(a.id);
    expect(eventsForA).toHaveLength(1);
    expect(eventsForA[0]?.runId).toBe(a.id);
  });
});

describe('cascade deletes', () => {
  it('takes the whole audit trail with the run', async () => {
    const run = await newRun();
    const step = await store.createStep({
      runId: run.id,
      index: 0,
      action: { type: 'click', ref: 'e1', value: null, description: 'x' },
      claim: 'y',
      policyMatches: [],
    });
    await store.createApproval({ runId: run.id, stepId: step.id, ruleIds: ['destructive'] });
    await store.appendEvent(run.id, 'run.created', { task: 'x', targetUrl: 'y' });

    await handle.sql`delete from runs where id = ${run.id}`;

    expect(await store.listSteps(run.id)).toEqual([]);
    expect(await store.listEvents(run.id)).toEqual([]);
    expect(await store.getPendingApproval(run.id)).toBeNull();
  });
});

describe('shutdown handling', () => {
  it('marks in-flight runs aborted so nothing is left claiming to be running', async () => {
    const running = await newRun();
    await store.updateRun(running.id, { status: 'running' });
    const paused = await newRun();
    await store.updateRun(paused.id, { status: 'awaiting_approval' });

    const abandoned = await store.abandonRunningRuns('api shut down');
    expect(abandoned).toContain(running.id);
    expect(abandoned).toContain(paused.id);

    const reloaded = await store.getRun(running.id);
    expect(reloaded?.status).toBe('aborted');
    expect(reloaded?.error).toBe('api shut down');
    expect(reloaded?.endedAt).not.toBeNull();
  });
});
