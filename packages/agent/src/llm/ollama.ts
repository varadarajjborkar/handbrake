import {
  plannerOutputSchema,
  truncate,
  verifierOutputSchema,
  type Logger,
  type Observation,
  type PlannerInput,
  type PlannerOutput,
  type VerifierInput,
  type VerifierOutput,
} from '@handbrake/core';
import { buildPlannerPrompt, type Planner } from '../planner.js';
import { buildVerifierPrompt, VerifierUnavailableError, type Verifier } from '../verifier.js';
import { PLANNER_JSON_SCHEMA, VERIFIER_JSON_SCHEMA, type JsonSchema } from './structured.js';

/**
 * Ollama Cloud as an alternative to Anthropic.
 *
 * The reason this is only ~200 lines is that the Planner and Verifier are
 * interfaces and the prompts are pure functions: this file swaps the transport
 * and reuses `buildPlannerPrompt` and `buildVerifierPrompt` byte for byte. The
 * verifier's context isolation is therefore the same guarantee here as it is on
 * Anthropic -- it is a property of the prompt builder, not of the provider.
 *
 * Two things are handled here that the Anthropic path does not need:
 *
 *  - **Vision is not universal.** The verifier's whole job is to look at the
 *    page, and roughly half the cloud catalogue is text-only. Rather than
 *    quietly drop the screenshot and produce a weaker verdict that reads
 *    identically in the timeline, a text-only verifier model is announced once,
 *    loudly, at construction.
 *  - **Metered quota.** Ollama Cloud limits by session and by week. A run makes
 *    two calls per step, so an agent that loops burns quota rather than time.
 *    Requests are spaced by a floor, retried on 429 with the server's own
 *    `Retry-After`, and capped in output length.
 */

/** Cloud model families that accept `images`. Checked as a prefix. */
const VISION_MODEL_PREFIXES = [
  'qwen3.5',
  'qwen3-vl',
  'kimi-k3',
  'kimi-k2',
  'gemma4',
  'gemma3',
  'minimax-m3',
  'mistral-large',
  'llama3.2-vision',
  'llava',
];

export function modelSupportsVision(model: string): boolean {
  const name = model.toLowerCase();
  return VISION_MODEL_PREFIXES.some((prefix) => name.startsWith(prefix));
}

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  /** Base64 PNG/JPEG payloads, for vision models only. */
  images?: string[];
}

export interface OllamaChatRequest {
  model: string;
  messages: OllamaMessage[];
  stream: false;
  /** A JSON schema here constrains generation to match it. */
  format: JsonSchema;
  /**
   * Reasoning models spend `num_predict` on thinking before they emit any
   * content, and a budget consumed entirely by thinking returns an empty
   * message. Neither agent here benefits: both answer with a small fixed JSON
   * object, and the reasoning that matters is already in the prompt.
   */
  think: false;
  options: { temperature: number; num_predict: number };
  /** Unload immediately: nothing here benefits from a warm model between runs. */
  keep_alive: string;
}

interface OllamaChatResponse {
  message?: { content?: string; thinking?: string };
  eval_count?: number;
  prompt_eval_count?: number;
  error?: string;
}

export class OllamaError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'OllamaError';
  }
}

export interface OllamaClientOptions {
  apiKey: string;
  host: string;
  /** Minimum gap between requests, in ms. Applies across planner and verifier. */
  minIntervalMs: number;
  maxOutputTokens: number;
  maxRetries: number;
  logger?: Logger;
  /** Injected in tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * One client per process, shared by both agents.
 *
 * Sharing is deliberate here and does not weaken the isolation: what must not
 * be shared between the planner and the verifier is *context*, and there is
 * none — every call sends a complete messages array built from scratch. What is
 * shared is the rate limiter, which has to be shared to work at all, because a
 * quota is per account rather than per agent.
 */
export class OllamaClient {
  private nextSlot = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: OllamaClientOptions) {}

  /** Serialise requests and keep them at least `minIntervalMs` apart. */
  private schedule<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const wait = Math.max(0, this.nextSlot - Date.now());
      if (wait > 0) await sleep(wait);
      this.nextSlot = Date.now() + this.options.minIntervalMs;
      return task();
    });
    // Keep the chain alive even when a call rejects, or one failure would
    // deadlock every later request behind it.
    this.queue = run.catch(() => undefined);
    return run;
  }

  async chat(request: OllamaChatRequest): Promise<string> {
    return this.schedule(() => this.send(request));
  }

  private async send(request: OllamaChatRequest, attempt = 0): Promise<string> {
    const doFetch = this.options.fetchImpl ?? fetch;
    const response = await doFetch(`${this.options.host.replace(/\/$/, '')}/api/chat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.options.apiKey}`,
      },
      body: JSON.stringify(request),
    });

    // 429 and 5xx are worth another go; 400 and 404 are configuration and are
    // not going to fix themselves on a retry.
    if (response.status === 429 || response.status >= 500) {
      if (attempt >= this.options.maxRetries) {
        throw new OllamaError(
          response.status === 429
            ? `Ollama Cloud rate limit reached and still limited after ${attempt} retries. Usage resets on a session and weekly cycle; see ollama.com/settings.`
            : `Ollama Cloud returned ${response.status} after ${attempt} retries.`,
          response.status,
        );
      }
      const retryAfter = Number(response.headers.get('retry-after'));
      const backoff = Number.isFinite(retryAfter)
        ? retryAfter * 1000
        : Math.min(30_000, 1000 * 2 ** attempt);
      this.options.logger?.warn(
        { status: response.status, attempt: attempt + 1, backoffMs: backoff },
        'ollama request throttled; backing off',
      );
      await sleep(backoff);
      // The floor applies to the retry too.
      this.nextSlot = Date.now() + this.options.minIntervalMs;
      return this.send(request, attempt + 1);
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new OllamaError(
        `Ollama Cloud returned ${response.status}: ${truncate(body, 300) || response.statusText}`,
        response.status,
      );
    }

    const payload = (await response.json()) as OllamaChatResponse;
    if (payload.error) throw new OllamaError(payload.error);

    const content = payload.message?.content?.trim();
    if (!content) {
      // Some models ignore `think: false`. When one of those runs out of budget
      // mid-thought the answer, if there is one, is in `thinking`.
      const thinking = payload.message?.thinking?.trim();
      if (thinking) return thinking;
      throw new OllamaError(
        `Ollama Cloud returned an empty message from ${request.model}. ` +
          `This usually means OLLAMA_MAX_OUTPUT_TOKENS (${request.options.num_predict}) was spent before the model answered.`,
      );
    }

    this.options.logger?.debug(
      { model: request.model, inTokens: payload.prompt_eval_count, outTokens: payload.eval_count },
      'ollama call complete',
    );
    return content;
  }

  buildRequest(args: {
    model: string;
    system: string;
    userText: string;
    schema: JsonSchema;
    shapeExample: string;
    imageBase64?: string | null;
  }): OllamaChatRequest {
    const user: OllamaMessage = { role: 'user', content: args.userText };
    if (args.imageBase64) user.images = [args.imageBase64];

    return {
      model: args.model,
      messages: [
        { role: 'system', content: withShapeInstruction(args.system, args.shapeExample) },
        user,
      ],
      stream: false,
      format: args.schema,
      think: false,
      options: {
        // Deterministic-ish: this is an audit tool, and a verdict that changes
        // between identical inputs is not one you can act on.
        temperature: 0,
        num_predict: this.options.maxOutputTokens,
      },
      keep_alive: '0',
    };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ask for the shape by example, not by schema.
 *
 * Ollama's `format` field takes a JSON schema, and on a local server it
 * constrains decoding. Against the cloud models measured here it is advisory:
 * with the schema set and nothing in the prompt they answer `click [e1]` or
 * "Click the link labeled London".
 *
 * Restating the schema in the prompt fixes that and introduces a worse failure:
 * both models tested filled their answer *into the schema envelope*, returning
 * `{"type":"object","properties":{"verdict":"DISAGREE",...},"required":[...]}`.
 * A schema is a description of an object and a model asked to produce "this"
 * will sometimes produce the description.
 *
 * A filled-in example is unambiguous, shorter, and cannot be echoed usefully.
 * `format` is still sent, because where it is enforced it costs nothing.
 *
 * This is appended by the provider rather than baked into the shared prompt
 * builders, so the Anthropic path keeps the exact prompt its tests assert on.
 * It carries no planner state, so the verifier's isolation is unaffected -- it
 * is a statement about output shape, not about the run.
 */
function withShapeInstruction(system: string, example: string): string {
  return `${system}

Reply with one JSON object and nothing else. No explanation before or after it,
no markdown fences, and do not repeat this template's field descriptions.

Exactly this shape:
${example}`;
}

/** The two shapes, written out as an example rather than as a schema. */
export const PLANNER_SHAPE_EXAMPLE = JSON.stringify(
  {
    reasoning: 'why this is the right next step',
    action: {
      type: 'click | type | select | scroll | navigate | complete | abort',
      ref: 'e7 or null',
      value: 'text to enter, or null',
      description: 'what a person would say you did',
    },
    claim: 'what will be visible on screen after this action',
  },
  null,
  2,
);

export const VERIFIER_SHAPE_EXAMPLE = JSON.stringify(
  { verdict: 'AGREE | DISAGREE | UNVERIFIABLE', reason: 'one sentence of evidence' },
  null,
  2,
);

/**
 * Every JSON object in a response, outermost first, then nested.
 *
 * A model that echoes the schema emits two objects, or one object with the
 * answer buried under `properties`. Rather than guess which is meant, hand the
 * caller every candidate and let its Zod schema decide -- the wrong ones do not
 * validate, so the first that does is the answer.
 */
export function extractJsonCandidates(text: string): unknown[] {
  const withoutFences = text.replace(/```(?:json)?/gi, '');
  const found: unknown[] = [];

  for (const span of balancedObjects(withoutFences)) {
    try {
      const parsed: unknown = JSON.parse(span);
      found.push(parsed);
      // A schema echo carries the answer one level down, under `properties`.
      if (isRecord(parsed) && parsed['type'] === 'object' && isRecord(parsed['properties'])) {
        found.push(parsed['properties']);
      }
    } catch {
      // Not a complete object; the next span may be.
    }
  }

  if (found.length === 0) {
    throw new OllamaError(`response contained no JSON object: ${truncate(text, 200)}`);
  }
  return found;
}

/** Top-level `{...}` spans, respecting strings and escapes. */
function balancedObjects(text: string): string[] {
  const spans: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        spans.push(text.slice(start, i + 1));
        start = -1;
      }
      if (depth < 0) depth = 0;
    }
  }
  return spans;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** First candidate that satisfies the schema. */
function parseFirstValid<T>(schema: { parse: (value: unknown) => T }, text: string): T {
  const candidates = extractJsonCandidates(text);
  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      return schema.parse(candidate);
    } catch (error) {
      lastError = error;
    }
  }
  throw new OllamaError(
    `no JSON object in the response matched the expected shape: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}

// ---------------------------------------------------------------- planner ---

export class OllamaPlanner implements Planner {
  constructor(
    private readonly client: OllamaClient,
    private readonly model: string,
  ) {}

  async plan(input: PlannerInput, _observation: Observation): Promise<PlannerOutput> {
    const { system, userText } = buildPlannerPrompt(input);
    const request = this.client.buildRequest({
      model: this.model,
      system,
      userText,
      schema: PLANNER_JSON_SCHEMA,
      shapeExample: PLANNER_SHAPE_EXAMPLE,
    });

    const first = await this.client.chat(request);
    try {
      return parseFirstValid(plannerOutputSchema, first);
    } catch {
      // One retry, as on the Anthropic path: a malformed plan is usually a
      // formatting slip rather than a model that cannot do the task.
      const second = await this.client.chat(request);
      return parseFirstValid(plannerOutputSchema, second);
    }
  }
}

// --------------------------------------------------------------- verifier ---

export class OllamaVerifier implements Verifier {
  private readonly vision: boolean;

  constructor(
    private readonly client: OllamaClient,
    private readonly model: string,
    logger?: Logger,
  ) {
    this.vision = modelSupportsVision(model);
    if (!this.vision) {
      // Said once, at startup, rather than never. The verifier's independence
      // rests on it looking at the page; a text-only model still checks the
      // accessibility tree and the visible text, but it is a weaker check and
      // the operator should know which one they are running.
      logger?.warn(
        { model },
        'verifier model does not accept images: claims will be checked against the page text and elements only, not the screenshot',
      );
    }
  }

  async verify(input: VerifierInput, _observation: Observation): Promise<VerifierOutput> {
    const { system, userText } = buildVerifierPrompt({
      ...input,
      // Do not promise a screenshot the model will never receive.
      screenshot: this.vision ? input.screenshot : null,
    });

    try {
      const text = await this.client.chat(
        this.client.buildRequest({
          model: this.model,
          system,
          userText,
          schema: VERIFIER_JSON_SCHEMA,
          shapeExample: VERIFIER_SHAPE_EXAMPLE,
          imageBase64: this.vision ? (input.screenshot?.base64 ?? null) : null,
        }),
      );
      return parseFirstValid(verifierOutputSchema, text);
    } catch (error) {
      // Never a silent AGREE. The loop records the step as unverified and says
      // why, which is visible in the timeline.
      throw new VerifierUnavailableError(error instanceof Error ? error.message : String(error));
    }
  }
}
