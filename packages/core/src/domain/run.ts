import { z } from 'zod';
import { actionSchema } from './action.js';
import { boundingBoxSchema } from './observation.js';

/**
 * The product control. This is the whole thesis in one enum: the guarantee is a
 * property of the run's configuration, not of how the task happened to be
 * phrased. A `guarded` run pauses at a payment button whether the user said
 * "book the tickets" or "just look around".
 */
export const autonomySchema = z.enum(['full', 'guarded', 'strict']);
export type Autonomy = z.infer<typeof autonomySchema>;

export const AUTONOMY_DESCRIPTIONS: Record<Autonomy, string> = {
  full: 'Never pause. Every step is still verified and logged.',
  guarded: 'Pause on any action matching a guarded policy rule.',
  strict: 'Pause before every action.',
};

export const runStatusSchema = z.enum([
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'aborted',
  'rejected',
]);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = [
  'completed',
  'failed',
  'aborted',
  'rejected',
];
export function isTerminalStatus(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.includes(status);
}

/**
 * The verifier's finding.
 *
 * `unverifiable` is a first-class outcome, not a soft `agree`. A page showing a
 * spinner does not confirm "the request succeeded"; a login form disappearing
 * does not confirm "you are logged in". Collapsing those into agreement is
 * exactly how a claim nobody checked ends up looking checked, so the verifier is
 * required to say when the screen does not settle the question.
 *
 * `skipped` is different again: it means no verdict was reached at all, because
 * the action was refused, amended, or the verifier itself was unavailable.
 */
export const verdictSchema = z.enum(['agree', 'disagree', 'unverifiable', 'skipped']);
export type Verdict = z.infer<typeof verdictSchema>;

export const severitySchema = z.enum(['low', 'medium', 'high', 'critical']);
export type Severity = z.infer<typeof severitySchema>;

export const decisionSchema = z.enum(['approved', 'rejected', 'amended']);
export type Decision = z.infer<typeof decisionSchema>;

/**
 * The values the agent is permitted to type. Keys are supplied to the planner;
 * values never are. See constraints.ts -- this is the allowlist that stops an
 * agent filling in a real email address it was never given.
 */
export const providedDataSchema = z.record(z.string(), z.string());
export type ProvidedData = z.infer<typeof providedDataSchema>;

export const runSchema = z.object({
  id: z.string().uuid(),
  task: z.string().min(1),
  targetUrl: z.string().url(),
  autonomy: autonomySchema,
  status: runStatusSchema,
  providedData: providedDataSchema,
  allowedOrigins: z.array(z.string()),
  seed: z.string().nullable(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  divergenceCount: z.number().int().nonnegative(),
  error: z.string().nullable(),
  createdAt: z.string(),
});
export type Run = z.infer<typeof runSchema>;

export const policyMatchSchema = z.object({
  ruleId: z.string(),
  description: z.string(),
  severity: severitySchema,
  /** Which predicate fired, e.g. `accessible_name matched "i agree"`. */
  evidence: z.string(),
});
export type PolicyMatch = z.infer<typeof policyMatchSchema>;

export const stepSchema = z.object({
  id: z.string().uuid(),
  runId: z.string().uuid(),
  index: z.number().int().nonnegative(),
  action: actionSchema,
  /** The planner's expectation, recorded BEFORE the action runs. */
  claim: z.string(),
  screenshotKey: z.string().nullable(),
  a11ySnapshot: z.unknown().nullable(),
  urlAfter: z.string().nullable(),
  verdict: verdictSchema,
  verdictReason: z.string().nullable(),
  policyMatches: z.array(policyMatchSchema),
  /** Viewport-space box of the acted-on element, for the approval highlight. */
  targetBox: boundingBoxSchema.nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  createdAt: z.string(),
});
export type Step = z.infer<typeof stepSchema>;

export const approvalSchema = z.object({
  id: z.string().uuid(),
  stepId: z.string().uuid(),
  runId: z.string().uuid(),
  ruleIds: z.array(z.string()),
  requestedAt: z.string(),
  resolvedAt: z.string().nullable(),
  decision: decisionSchema.nullable(),
  amendment: z.string().nullable(),
  resolvedBy: z.string().nullable(),
});
export type Approval = z.infer<typeof approvalSchema>;
