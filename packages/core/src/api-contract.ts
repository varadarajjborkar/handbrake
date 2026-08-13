import { z } from 'zod';
import { autonomySchema, providedDataSchema, runSchema, stepSchema } from './domain/run.js';

/**
 * The HTTP contract, defined once and imported by both sides. The web app
 * validates responses with the same schemas the API validates requests with,
 * so a shape change breaks the build rather than the browser.
 */

export const createRunRequestSchema = z.object({
  task: z.string().min(3).max(2000),
  targetUrl: z.string().url(),
  autonomy: autonomySchema.default('guarded'),
  /**
   * The complete set of values this run may type. Anything not in here cannot
   * be entered into the page -- see packages/core/src/constraints.ts.
   */
  providedData: providedDataSchema.default({}),
  /**
   * Defaults to the origin of `targetUrl`. Navigation anywhere else aborts.
   */
  allowedOrigins: z.array(z.string().url()).optional(),
  seed: z.string().max(64).nullable().default(null),
});
export type CreateRunRequest = z.infer<typeof createRunRequestSchema>;

export const approvalDecisionRequestSchema = z
  .object({
    decision: z.enum(['approved', 'rejected', 'amended']),
    /** Required for `amended`: free-text instruction replacing the action. */
    amendment: z.string().min(1).max(500).nullable().default(null),
    resolvedBy: z.string().max(120).nullable().default(null),
  })
  .superRefine((body, ctx) => {
    if (body.decision === 'amended' && !body.amendment) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['amendment'],
        message: 'amendment text is required when decision is "amended"',
      });
    }
  });
export type ApprovalDecisionRequest = z.infer<typeof approvalDecisionRequestSchema>;

export const runSummarySchema = runSchema.extend({
  stepCount: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative().nullable(),
});
export type RunSummary = z.infer<typeof runSummarySchema>;

export const runDetailSchema = z.object({
  run: runSchema,
  steps: z.array(stepSchema),
});
export type RunDetail = z.infer<typeof runDetailSchema>;

export const listRunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  status: z.string().optional(),
});

/** Path of the API endpoint that streams a run's events over SSE. */
export function runStreamPath(runId: string): string {
  return `/api/runs/${runId}/events`;
}

/** Path of the API endpoint that proxies a screenshot out of object storage. */
export function screenshotPath(key: string): string {
  return `/api/screenshots/${encodeURIComponent(key)}`;
}
