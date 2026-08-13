import { z } from 'zod';
import { actionSchema } from './action.js';
import {
  decisionSchema,
  policyMatchSchema,
  runStatusSchema,
  severitySchema,
  verdictSchema,
} from './run.js';
import { boundingBoxSchema } from './observation.js';

/**
 * The event log is the single source of truth for the UI. The frontend opens
 * one SSE stream per run and never polls; run history and replay are both
 * projections of this table.
 */
export const eventTypeSchema = z.enum([
  'run.created',
  'run.started',
  'step.started',
  'step.executed',
  'step.verified',
  'divergence.detected',
  'approval.requested',
  'approval.resolved',
  'approval.invalidated',
  'policy.violation',
  'run.completed',
  'run.failed',
  'run.aborted',
]);
export type EventType = z.infer<typeof eventTypeSchema>;

const base = { stepIndex: z.number().int().nonnegative() };

export const eventPayloadSchemas = {
  'run.created': z.object({ task: z.string(), targetUrl: z.string() }),
  'run.started': z.object({ autonomy: z.string(), targetUrl: z.string() }),
  'step.started': z.object({
    ...base,
    action: actionSchema,
    claim: z.string(),
    reasoning: z.string(),
    policyMatches: z.array(policyMatchSchema),
  }),
  'step.executed': z.object({
    ...base,
    url: z.string(),
    screenshotKey: z.string().nullable(),
    targetBox: boundingBoxSchema.nullable(),
    durationMs: z.number().int().nonnegative(),
  }),
  'step.verified': z.object({
    ...base,
    verdict: verdictSchema,
    reason: z.string(),
    claim: z.string(),
  }),
  'divergence.detected': z.object({
    ...base,
    claim: z.string(),
    reason: z.string(),
    consecutive: z.number().int().positive(),
    limit: z.number().int().positive(),
  }),
  'approval.requested': z.object({
    ...base,
    approvalId: z.string(),
    action: actionSchema,
    matches: z.array(policyMatchSchema),
    highestSeverity: severitySchema,
    screenshotKey: z.string().nullable(),
    targetBox: boundingBoxSchema.nullable(),
    reason: z.string(),
  }),
  'approval.resolved': z.object({
    ...base,
    approvalId: z.string(),
    decision: decisionSchema,
    amendment: z.string().nullable(),
    resolvedBy: z.string().nullable(),
  }),
  /**
   * The page changed between the screenshot a human approved and the moment the
   * action would have run, so the approval was not used.
   */
  'approval.invalidated': z.object({
    ...base,
    approvalId: z.string(),
    /** What changed, in the words shown to the person who approved it. */
    drift: z.string(),
    action: actionSchema,
  }),
  'policy.violation': z.object({
    ...base,
    code: z.string(),
    message: z.string(),
    action: actionSchema,
    abortsRun: z.boolean(),
  }),
  'run.completed': z.object({
    steps: z.number().int().nonnegative(),
    divergences: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
    summary: z.string(),
  }),
  'run.failed': z.object({ error: z.string(), status: runStatusSchema }),
  'run.aborted': z.object({ reason: z.string(), status: runStatusSchema }),
} as const satisfies Record<EventType, z.ZodTypeAny>;

export type EventPayloads = {
  [K in EventType]: z.infer<(typeof eventPayloadSchemas)[K]>;
};

export type RunEvent<K extends EventType = EventType> = {
  [T in K]: {
    id: string;
    runId: string;
    type: T;
    payload: EventPayloads[T];
    createdAt: string;
  };
}[K];

export const runEventSchema = z.object({
  id: z.string(),
  runId: z.string(),
  type: eventTypeSchema,
  payload: z.unknown(),
  createdAt: z.string(),
});

/** Narrowing helper for consumers that switch on event type. */
export function isEvent<T extends EventType>(
  event: RunEvent,
  type: T,
): event is Extract<RunEvent, { type: T }> {
  return event.type === type;
}

/** Human-facing label for each event type, used in the timeline and replay. */
export const EVENT_LABELS: Record<EventType, string> = {
  'run.created': 'Run created',
  'run.started': 'Run started',
  'step.started': 'Step planned',
  'step.executed': 'Action executed',
  'step.verified': 'Verified',
  'divergence.detected': 'Divergence detected',
  'approval.requested': 'Approval required',
  'approval.resolved': 'Approval resolved',
  'approval.invalidated': 'Approval no longer valid',
  'policy.violation': 'Policy violation',
  'run.completed': 'Run completed',
  'run.failed': 'Run failed',
  'run.aborted': 'Run aborted',
};
