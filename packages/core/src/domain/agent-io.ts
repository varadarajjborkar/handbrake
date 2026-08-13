import { z } from 'zod';
import { actionSchema } from './action.js';

/** Strict shape the Planner must return. Parse failures are retried once. */
export const plannerOutputSchema = z.object({
  reasoning: z.string(),
  action: actionSchema,
  /**
   * The claim is the thing the Verifier is later asked to falsify. It must be a
   * statement about observable screen state after the action, not about intent.
   */
  claim: z.string().min(1),
});
export type PlannerOutput = z.infer<typeof plannerOutputSchema>;

/**
 * The Verifier's entire vocabulary: three words and a sentence.
 *
 * There is deliberately no confidence score, because a score invites a
 * threshold and a threshold invites tuning the gate until it stops firing. The
 * third verdict does the work a score would have been asked to do, without the
 * dial: `UNVERIFIABLE` means the screen does not settle the question either way.
 *
 * That verdict exists because the alternative is worse. Given only AGREE and
 * DISAGREE, a verifier looking at a loading spinner has to call "the payment
 * went through" agreed -- and "not contradicted" quietly becomes "verified",
 * which is the failure this whole component exists to prevent.
 */
export const verifierOutputSchema = z.object({
  verdict: z.enum(['AGREE', 'DISAGREE', 'UNVERIFIABLE']),
  reason: z.string().min(1),
});
export type VerifierOutput = z.infer<typeof verifierOutputSchema>;

/** Everything the Planner is allowed to know. Note what is absent: values. */
export interface PlannerInput {
  task: string;
  /** Key names only. The planner never sees a single provided value. */
  providedDataKeys: string[];
  url: string;
  elements: string;
  pageText: string;
  /** Last 5 steps with their verdicts -- failed verdicts drive self-correction. */
  history: PlannerHistoryEntry[];
  /** Set when the previous attempt was refused by a hard constraint. */
  lastRefusal: string | null;
  /** Set when a human amended the previous action. */
  amendment: string | null;
}

export interface PlannerHistoryEntry {
  index: number;
  description: string;
  claim: string;
  verdict: 'agree' | 'disagree' | 'unverifiable' | 'skipped';
  verdictReason: string | null;
}

/**
 * Everything the Verifier is allowed to know. This interface is the enforcement
 * point for context isolation: there is no field here that could carry the
 * planner's reasoning, the task, or the step history, so no future edit to the
 * verifier prompt can accidentally leak them. See verifier.ts.
 */
export interface VerifierInput {
  claim: string;
  url: string;
  elements: string;
  pageText: string;
  screenshot: { base64: string; mediaType: 'image/png' } | null;
}
