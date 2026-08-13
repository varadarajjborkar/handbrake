import { randomUUID } from 'node:crypto';
import {
  nowIso,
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

/**
 * In-memory implementation of the same `RunStore` port Postgres implements.
 *
 * This exists so `pnpm demo` can prove the entire planner -> policy -> approval
 * -> verifier loop in a terminal with no database, no queue and no object store
 * running. Milestone 6 was validated this way before any UI existed, and the
 * e2e suite still uses it to stay hermetic.
 */
export class MemoryRunStore implements RunStore {
  private readonly runs = new Map<string, Run>();
  private readonly steps: Step[] = [];
  private readonly approvals: Approval[] = [];
  private readonly events: RunEvent[] = [];
  private seq = 0;

  createRun(input: {
    task: string;
    targetUrl: string;
    autonomy: Run['autonomy'];
    providedData: Run['providedData'];
    allowedOrigins: string[];
    seed: string | null;
  }): Run {
    const run: Run = {
      id: randomUUID(),
      status: 'queued',
      startedAt: null,
      endedAt: null,
      divergenceCount: 0,
      error: null,
      createdAt: nowIso(),
      ...input,
    };
    this.runs.set(run.id, run);
    return run;
  }

  async getRun(runId: string): Promise<Run | null> {
    return this.runs.get(runId) ?? null;
  }

  async updateRun(runId: string, patch: RunPatch): Promise<void> {
    const run = this.runs.get(runId);
    if (!run) return;
    this.runs.set(runId, { ...run, ...patch, error: patch.error ?? run.error });
  }

  async createStep(input: NewStep): Promise<Step> {
    const step: Step = {
      id: randomUUID(),
      runId: input.runId,
      index: input.index,
      action: input.action,
      claim: input.claim,
      policyMatches: input.policyMatches,
      screenshotKey: null,
      a11ySnapshot: null,
      urlAfter: null,
      verdict: 'skipped',
      verdictReason: null,
      targetBox: null,
      durationMs: null,
      createdAt: nowIso(),
    };
    this.steps.push(step);
    return step;
  }

  async updateStep(stepId: string, patch: StepPatch): Promise<void> {
    const index = this.steps.findIndex((step) => step.id === stepId);
    const existing = this.steps[index];
    if (index === -1 || !existing) return;
    this.steps[index] = { ...existing, ...patch };
  }

  async listSteps(runId: string): Promise<Step[]> {
    return this.steps.filter((step) => step.runId === runId).sort((a, b) => a.index - b.index);
  }

  async createApproval(input: NewApproval): Promise<Approval> {
    const approval: Approval = {
      id: randomUUID(),
      runId: input.runId,
      stepId: input.stepId,
      ruleIds: input.ruleIds,
      requestedAt: nowIso(),
      resolvedAt: null,
      decision: null,
      amendment: null,
      resolvedBy: null,
    };
    this.approvals.push(approval);
    return approval;
  }

  async getApproval(approvalId: string): Promise<Approval | null> {
    return this.approvals.find((approval) => approval.id === approvalId) ?? null;
  }

  async getPendingApproval(runId: string): Promise<Approval | null> {
    return (
      this.approvals.find(
        (approval) => approval.runId === runId && approval.resolvedAt === null,
      ) ?? null
    );
  }

  async resolveApproval(
    approvalId: string,
    decision: Decision,
    amendment: string | null,
    resolvedBy: string | null,
  ): Promise<Approval> {
    const index = this.approvals.findIndex((approval) => approval.id === approvalId);
    const existing = this.approvals[index];
    if (index === -1 || !existing) throw new Error(`unknown approval ${approvalId}`);
    if (existing.resolvedAt !== null) {
      throw new Error(`approval ${approvalId} has already been resolved`);
    }
    const resolved: Approval = {
      ...existing,
      decision,
      amendment,
      resolvedBy,
      resolvedAt: nowIso(),
    };
    this.approvals[index] = resolved;
    return resolved;
  }

  async appendEvent<T extends EventType>(
    runId: string,
    type: T,
    payload: EventPayloads[T],
  ): Promise<RunEvent<T>> {
    this.seq += 1;
    const event = {
      id: String(this.seq),
      runId,
      type,
      payload,
      createdAt: nowIso(),
    } as RunEvent<T>;
    // The generic RunEvent<T> is a narrowed member of the RunEvent union;
    // TypeScript cannot see that through the type parameter.
    this.events.push(event as RunEvent);
    return event;
  }

  async listEvents(runId: string, afterSeq = 0): Promise<RunEvent[]> {
    return this.events.filter((event) => event.runId === runId && Number(event.id) > afterSeq);
  }
}
