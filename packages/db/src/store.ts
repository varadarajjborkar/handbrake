import {
  actionSchema,
  observationSchema,
  policyMatchSchema,
  boundingBoxSchema,
  providedDataSchema,
  type Approval,
  type Decision,
  type EventPayloads,
  type EventType,
  type NewApproval,
  type NewStep,
  type Run,
  type RunEvent,
  type RunPatch,
  type RunStore,
  type Step,
  type StepPatch,
} from '@handbrake/core';
import { and, asc, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from './client.js';
import { approvals, events, runs, steps } from './schema.js';

type RunRow = typeof runs.$inferSelect;
type StepRow = typeof steps.$inferSelect;
type ApprovalRow = typeof approvals.$inferSelect;
type EventRow = typeof events.$inferSelect;

const iso = (value: Date | null): string | null => value?.toISOString() ?? null;

/**
 * jsonb columns come back as `unknown`. Rather than casting, every read is
 * re-validated against the same Zod schema the writer used. It costs a
 * microsecond and it means a hand-edited row or a schema drift surfaces as a
 * parse error at the boundary instead of as a mystery three layers in.
 */
const policyMatchesSchema = z.array(policyMatchSchema);

export function toRun(row: RunRow): Run {
  return {
    id: row.id,
    task: row.task,
    targetUrl: row.targetUrl,
    autonomy: row.autonomy,
    status: row.status,
    providedData: providedDataSchema.parse(row.providedData),
    allowedOrigins: row.allowedOrigins,
    seed: row.seed,
    startedAt: iso(row.startedAt),
    endedAt: iso(row.endedAt),
    divergenceCount: row.divergenceCount,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toStep(row: StepRow): Step {
  return {
    id: row.id,
    runId: row.runId,
    index: row.index,
    action: actionSchema.parse(row.action),
    claim: row.claim,
    screenshotKey: row.screenshotKey,
    a11ySnapshot: row.a11ySnapshot ?? null,
    urlAfter: row.urlAfter,
    verdict: row.verdict,
    verdictReason: row.verdictReason,
    policyMatches: policyMatchesSchema.parse(row.policyMatches),
    targetBox: row.targetBox ? boundingBoxSchema.parse(row.targetBox) : null,
    durationMs: row.durationMs,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toApproval(row: ApprovalRow): Approval {
  return {
    id: row.id,
    runId: row.runId,
    stepId: row.stepId,
    ruleIds: row.ruleIds,
    requestedAt: row.requestedAt.toISOString(),
    resolvedAt: iso(row.resolvedAt),
    decision: row.decision,
    amendment: row.amendment,
    resolvedBy: row.resolvedBy,
  };
}

export function toEvent(row: EventRow): RunEvent {
  return {
    // The sequence, not the uuid, is the client-facing id: SSE reconnection
    // sends it back as Last-Event-ID and we resume from exactly there.
    id: String(row.seq),
    runId: row.runId,
    type: row.type,
    payload: row.payload,
    createdAt: row.createdAt.toISOString(),
  } as RunEvent;
}

export class PgRunStore implements RunStore {
  constructor(private readonly db: Database) {}

  async getRun(runId: string): Promise<Run | null> {
    const [row] = await this.db.select().from(runs).where(eq(runs.id, runId)).limit(1);
    return row ? toRun(row) : null;
  }

  async updateRun(runId: string, patch: RunPatch): Promise<void> {
    const values: Partial<typeof runs.$inferInsert> = {};
    if (patch.status !== undefined) values.status = patch.status;
    if (patch.startedAt !== undefined) values.startedAt = new Date(patch.startedAt);
    if (patch.endedAt !== undefined) values.endedAt = new Date(patch.endedAt);
    if (patch.divergenceCount !== undefined) values.divergenceCount = patch.divergenceCount;
    if (patch.error !== undefined) values.error = patch.error;
    if (Object.keys(values).length === 0) return;
    await this.db.update(runs).set(values).where(eq(runs.id, runId));
  }

  async createStep(step: NewStep): Promise<Step> {
    const [row] = await this.db
      .insert(steps)
      .values({
        runId: step.runId,
        index: step.index,
        action: step.action,
        claim: step.claim,
        policyMatches: step.policyMatches,
      })
      .returning();
    if (!row) throw new Error('failed to insert step');
    return toStep(row);
  }

  async updateStep(stepId: string, patch: StepPatch): Promise<void> {
    const values: Partial<typeof steps.$inferInsert> = {};
    if (patch.screenshotKey !== undefined) values.screenshotKey = patch.screenshotKey;
    if (patch.a11ySnapshot !== undefined) values.a11ySnapshot = patch.a11ySnapshot;
    if (patch.urlAfter !== undefined) values.urlAfter = patch.urlAfter;
    if (patch.verdict !== undefined) values.verdict = patch.verdict;
    if (patch.verdictReason !== undefined) values.verdictReason = patch.verdictReason;
    if (patch.targetBox !== undefined) values.targetBox = patch.targetBox;
    if (patch.durationMs !== undefined) values.durationMs = patch.durationMs;
    if (Object.keys(values).length === 0) return;
    await this.db.update(steps).set(values).where(eq(steps.id, stepId));
  }

  async listSteps(runId: string): Promise<Step[]> {
    const rows = await this.db
      .select()
      .from(steps)
      .where(eq(steps.runId, runId))
      .orderBy(asc(steps.index));
    return rows.map(toStep);
  }

  async createApproval(approval: NewApproval): Promise<Approval> {
    const [row] = await this.db
      .insert(approvals)
      .values({
        runId: approval.runId,
        stepId: approval.stepId,
        ruleIds: approval.ruleIds,
      })
      .returning();
    if (!row) throw new Error('failed to insert approval');
    return toApproval(row);
  }

  async getApproval(approvalId: string): Promise<Approval | null> {
    const [row] = await this.db
      .select()
      .from(approvals)
      .where(eq(approvals.id, approvalId))
      .limit(1);
    return row ? toApproval(row) : null;
  }

  async getPendingApproval(runId: string): Promise<Approval | null> {
    const [row] = await this.db
      .select()
      .from(approvals)
      .where(and(eq(approvals.runId, runId), isNull(approvals.resolvedAt)))
      .limit(1);
    return row ? toApproval(row) : null;
  }

  async resolveApproval(
    approvalId: string,
    decision: Decision,
    amendment: string | null,
    resolvedBy: string | null,
  ): Promise<Approval> {
    // Conditional on `resolved_at is null`, so two humans hitting Approve and
    // Reject at the same moment cannot both win. The second update matches no
    // rows and is reported as already-resolved.
    const [row] = await this.db
      .update(approvals)
      .set({ decision, amendment, resolvedBy, resolvedAt: new Date() })
      .where(and(eq(approvals.id, approvalId), isNull(approvals.resolvedAt)))
      .returning();
    if (!row) {
      const existing = await this.getApproval(approvalId);
      throw new ApprovalAlreadyResolvedError(approvalId, existing?.decision ?? null);
    }
    return toApproval(row);
  }

  async appendEvent<T extends EventType>(
    runId: string,
    type: T,
    payload: EventPayloads[T],
  ): Promise<RunEvent<T>> {
    const [row] = await this.db.insert(events).values({ runId, type, payload }).returning();
    if (!row) throw new Error('failed to insert event');
    return toEvent(row) as RunEvent<T>;
  }

  async listEvents(runId: string, afterSeq = 0): Promise<RunEvent[]> {
    const rows = await this.db
      .select()
      .from(events)
      .where(and(eq(events.runId, runId), gt(events.seq, afterSeq)))
      .orderBy(asc(events.seq));
    return rows.map(toEvent);
  }

  /** Run history for the dashboard, with step counts folded in. */
  async listRuns(limit = 50, status?: string): Promise<(Run & { stepCount: number })[]> {
    const stepCounts = this.db
      .select({ runId: steps.runId, count: sql<number>`count(*)::int`.as('count') })
      .from(steps)
      .groupBy(steps.runId)
      .as('step_counts');

    const rows = await this.db
      .select({ run: runs, stepCount: stepCounts.count })
      .from(runs)
      .leftJoin(stepCounts, eq(stepCounts.runId, runs.id))
      .where(status ? eq(runs.status, status as Run['status']) : undefined)
      .orderBy(desc(runs.createdAt))
      .limit(limit);

    return rows.map((row) => ({ ...toRun(row.run), stepCount: row.stepCount ?? 0 }));
  }

  async createRun(input: {
    task: string;
    targetUrl: string;
    autonomy: Run['autonomy'];
    providedData: Run['providedData'];
    allowedOrigins: string[];
    seed: string | null;
  }): Promise<Run> {
    const [row] = await this.db.insert(runs).values(input).returning();
    if (!row) throw new Error('failed to insert run');
    return toRun(row);
  }

  /** Used by graceful shutdown to mark orphaned runs. */
  async abandonRunningRuns(reason: string): Promise<string[]> {
    const rows = await this.db
      .update(runs)
      .set({ status: 'aborted', error: reason, endedAt: new Date() })
      .where(sql`${runs.status} in ('running', 'awaiting_approval', 'queued')`)
      .returning({ id: runs.id });
    return rows.map((row) => row.id);
  }

  async getStepById(stepId: string): Promise<Step | null> {
    const [row] = await this.db.select().from(steps).where(eq(steps.id, stepId)).limit(1);
    return row ? toStep(row) : null;
  }

  /** Re-parse a stored observation when replaying a step. */
  static parseObservation(raw: unknown) {
    return observationSchema.safeParse(raw);
  }
}

export class ApprovalAlreadyResolvedError extends Error {
  constructor(
    readonly approvalId: string,
    readonly existingDecision: Decision | null,
  ) {
    super(
      `approval ${approvalId} has already been resolved${
        existingDecision ? ` as "${existingDecision}"` : ''
      }`,
    );
    this.name = 'ApprovalAlreadyResolvedError';
  }
}
