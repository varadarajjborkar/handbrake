import type { Action } from './domain/action.js';
import type { EventPayloads, EventType, RunEvent } from './domain/events.js';
import type { BoundingBox, Observation } from './domain/observation.js';
import type {
  Approval,
  Decision,
  PolicyMatch,
  Run,
  RunStatus,
  Step,
  Verdict,
} from './domain/run.js';

/**
 * Ports the run loop depends on. Concrete adapters live outside `core`:
 * Postgres in `@handbrake/db`, S3/MinIO and Redis in `@handbrake/api`,
 * in-memory equivalents in `@handbrake/agent` for the headless CLI and tests.
 *
 * The reason this seam exists is practical, not architectural taste: it lets
 * `pnpm demo` prove the full planner -> policy -> approval -> verifier loop in a
 * terminal with no database, no queue and no object store running, which is how
 * milestone 6 was validated before any UI existed.
 */

export interface RunPatch {
  status?: RunStatus;
  startedAt?: string;
  endedAt?: string;
  divergenceCount?: number;
  error?: string | null;
}

export interface NewStep {
  runId: string;
  index: number;
  action: Action;
  claim: string;
  policyMatches: PolicyMatch[];
}

export interface StepPatch {
  screenshotKey?: string | null;
  a11ySnapshot?: Observation | null;
  urlAfter?: string | null;
  verdict?: Verdict;
  verdictReason?: string | null;
  targetBox?: BoundingBox | null;
  durationMs?: number | null;
}

export interface NewApproval {
  runId: string;
  stepId: string;
  ruleIds: string[];
}

export interface RunStore {
  getRun(runId: string): Promise<Run | null>;
  updateRun(runId: string, patch: RunPatch): Promise<void>;

  createStep(step: NewStep): Promise<Step>;
  updateStep(stepId: string, patch: StepPatch): Promise<void>;
  listSteps(runId: string): Promise<Step[]>;

  createApproval(approval: NewApproval): Promise<Approval>;
  getApproval(approvalId: string): Promise<Approval | null>;
  getPendingApproval(runId: string): Promise<Approval | null>;
  resolveApproval(
    approvalId: string,
    decision: Decision,
    amendment: string | null,
    resolvedBy: string | null,
  ): Promise<Approval>;

  appendEvent<T extends EventType>(
    runId: string,
    type: T,
    payload: EventPayloads[T],
  ): Promise<RunEvent<T>>;
  listEvents(runId: string, afterSeq?: number): Promise<RunEvent[]>;
}

/** Persists an event and fans it out to any live SSE subscribers. */
export interface RunEventEmitter {
  emit<T extends EventType>(type: T, payload: EventPayloads[T]): Promise<RunEvent<T>>;
}

export interface BlobStore {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<{ body: Uint8Array; contentType: string } | null>;
}

export interface ApprovalRequest {
  runId: string;
  stepId: string;
  stepIndex: number;
  action: Action;
  matches: PolicyMatch[];
  screenshotKey: string | null;
  targetBox: BoundingBox | null;
  /** Why the run paused, in one sentence, for the approval card. */
  reason: string;
}

export interface ApprovalResolution {
  decision: Decision;
  amendment: string | null;
  resolvedBy: string | null;
}

/**
 * Blocks the run until a human decides. Implementations: Redis pub/sub with a
 * database-poll fallback in production, an auto-responder in tests, and an
 * interactive terminal prompt for the CLI demo.
 */
export interface ApprovalGate {
  request(request: ApprovalRequest): Promise<ApprovalResolution>;
}

export interface Logger {
  debug(obj: Record<string, unknown>, msg?: string): void;
  info(obj: Record<string, unknown>, msg?: string): void;
  warn(obj: Record<string, unknown>, msg?: string): void;
  error(obj: Record<string, unknown>, msg?: string): void;
}
