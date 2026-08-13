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
  options: { temperature: number; num_predict: number };
  /** Unload immediately: nothing here benefits from a warm model between runs. */
  keep_alive: string;
}

interface OllamaChatResponse {
  message?: { content?: string };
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
    if (!content) throw new OllamaError('Ollama Cloud returned an empty message.');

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
    imageBase64?: string | null;
  }): OllamaChatRequest {
    const user: OllamaMessage = { role: 'user', content: args.userText };
    if (args.imageBase64) user.images = [args.imageBase64];

    return {
      model: args.model,
      messages: [{ role: 'system', content: args.system }, user],
      stream: false,
      format: args.schema,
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

/** Pull the JSON object out of a response that may be wrapped in prose or fences. */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = (fenced?.[1] ?? text).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new OllamaError(`response was not JSON: ${truncate(text, 200)}`);
  }
  return JSON.parse(candidate.slice(start, end + 1));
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
    });

    const first = await this.client.chat(request);
    try {
      return plannerOutputSchema.parse(extractJson(first));
    } catch {
      // One retry, as on the Anthropic path: a malformed plan is usually a
      // formatting slip rather than a model that cannot do the task.
      const second = await this.client.chat(request);
      return plannerOutputSchema.parse(extractJson(second));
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
          imageBase64: this.vision ? (input.screenshot?.base64 ?? null) : null,
        }),
      );
      return verifierOutputSchema.parse(extractJson(text));
    } catch (error) {
      // Never a silent AGREE. The loop records the step as unverified and says
      // why, which is visible in the timeline.
      throw new VerifierUnavailableError(error instanceof Error ? error.message : String(error));
    }
  }
}
