import {
  approvalSchema,
  runEventSchema,
  runSchema,
  runSummarySchema,
  screenshotPath,
  stepSchema,
  type Approval,
  type Autonomy,
  type ProvidedData,
  type Run,
  type RunEvent,
  type RunSummary,
  type Step,
} from '@handbrake/core/contract';
import { z } from 'zod';

/**
 * The API client.
 *
 * Every response is parsed with the same schema the API validated the data
 * with on the way out. That is deliberate: if the contract in
 * `@handbrake/core` changes, this breaks loudly at the boundary instead of
 * quietly rendering `undefined` three components deeper.
 */
export const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: unknown = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// Generic over the schema rather than its output type: several of these
// schemas have defaults, so their input and output types differ and a
// `ZodType<T>` parameter would silently pick the wrong one.
async function request<S extends z.ZodTypeAny>(
  path: string,
  schema: S,
  init?: RequestInit,
): Promise<z.infer<S>> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  });

  const raw: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      raw && typeof raw === 'object' && 'message' in raw && typeof raw.message === 'string'
        ? raw.message
        : `${response.status} ${response.statusText}`;
    throw new ApiError(response.status, message, raw);
  }

  return schema.parse(raw);
}

// ------------------------------------------------------------------ runs ---

export async function listRuns(status?: string): Promise<RunSummary[]> {
  const query = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
  const { runs } = await request(
    `/api/runs${query}`,
    z.object({ runs: z.array(runSummarySchema) }),
  );
  return runs;
}

export async function getRun(runId: string): Promise<{ run: Run; steps: Step[] }> {
  return request(`/api/runs/${runId}`, z.object({ run: runSchema, steps: z.array(stepSchema) }));
}

export async function getHistory(runId: string): Promise<RunEvent[]> {
  const { events } = await request(
    `/api/runs/${runId}/history`,
    z.object({ events: z.array(runEventSchema) }),
  );
  return events as RunEvent[];
}

export interface CreateRunInput {
  task: string;
  targetUrl: string;
  autonomy: Autonomy;
  providedData: ProvidedData;
}

export async function createRun(input: CreateRunInput): Promise<Run> {
  const { run } = await request('/api/runs', z.object({ run: runSchema }), {
    method: 'POST',
    body: JSON.stringify({ ...input, seed: null }),
  });
  return run;
}

// ------------------------------------------------------------- approvals ---

export async function getPendingApproval(runId: string): Promise<Approval | null> {
  try {
    const { approval } = await request(
      `/api/runs/${runId}/approval`,
      z.object({ approval: approvalSchema }),
    );
    return approval;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export async function resolveApproval(
  approvalId: string,
  decision: 'approved' | 'rejected' | 'amended',
  amendment: string | null,
): Promise<Approval> {
  const { approval } = await request(
    `/api/approvals/${approvalId}`,
    z.object({ approval: approvalSchema }),
    {
      method: 'POST',
      body: JSON.stringify({ decision, amendment, resolvedBy: 'operator' }),
    },
  );
  return approval;
}

// ---------------------------------------------------------------- policy ---

export const policyRuleSchema = z.object({
  id: z.string(),
  description: z.string(),
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  enabled: z.boolean(),
});
export type PolicyRuleSummary = z.infer<typeof policyRuleSchema>;

export async function getPolicy(): Promise<{ version: string; rules: PolicyRuleSummary[] }> {
  return request(
    '/api/policy',
    z.object({ version: z.string(), rules: z.array(policyRuleSchema) }),
  );
}

// ----------------------------------------------------------- screenshots ---

/** Absolute URL of a screenshot, proxied out of object storage by the API. */
export function screenshotUrl(key: string): string {
  return `${API_BASE}${screenshotPath(key)}`;
}

/** The SSE endpoint for a run's event stream. */
export function streamUrl(runId: string): string {
  return `${API_BASE}/api/runs/${runId}/events`;
}
