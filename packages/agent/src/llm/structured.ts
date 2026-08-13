import type Anthropic from '@anthropic-ai/sdk';
import { extractJsonObject } from '@handbrake/core';
import type { z } from 'zod';

/**
 * Structured-output plumbing shared by the Planner and the Verifier.
 *
 * The JSON Schemas below are written by hand rather than derived from the Zod
 * schemas. The SDK ships a `zodOutputFormat` helper, but it targets Zod 4 while
 * the rest of this repo (and Drizzle) is on Zod 3; hand-writing two small
 * schemas is a smaller price than a monorepo-wide Zod migration for two call
 * sites. The API still constrains the model's output to the schema, and the
 * response is then re-validated with the Zod schema that the rest of the
 * codebase already treats as authoritative -- so a drift between the two shows
 * up as a parse error rather than as bad data flowing onward.
 */

export type JsonSchema = Record<string, unknown>;

const nullableString = { anyOf: [{ type: 'string' }, { type: 'null' }] } as const;

export const PLANNER_JSON_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    reasoning: { type: 'string' },
    action: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['click', 'type', 'select', 'scroll', 'navigate', 'complete', 'abort'],
        },
        ref: nullableString,
        value: nullableString,
        description: { type: 'string' },
      },
      required: ['type', 'ref', 'value', 'description'],
      additionalProperties: false,
    },
    claim: { type: 'string' },
  },
  required: ['reasoning', 'action', 'claim'],
  additionalProperties: false,
};

export const VERIFIER_JSON_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['AGREE', 'DISAGREE', 'UNVERIFIABLE'] },
    reason: { type: 'string' },
  },
  required: ['verdict', 'reason'],
  additionalProperties: false,
};

export class StructuredOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StructuredOutputError';
  }
}

/** Concatenate the text blocks of a response. */
export function textOf(message: Anthropic.Message): string {
  return message.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

/**
 * Validate a structured response against the Zod schema that owns the type.
 * `extractJsonObject` is a safety net for the rare case where a model wraps its
 * JSON in prose despite the schema constraint -- a formatting slip should not
 * be a failed run.
 */
export function parseStructured<T extends z.ZodTypeAny>(
  schema: T,
  message: Anthropic.Message,
): z.infer<T> {
  const text = textOf(message);
  if (!text) throw new StructuredOutputError('model returned no text content');

  const candidate = extractJsonObject(text) ?? text;

  let raw: unknown;
  try {
    raw = JSON.parse(candidate);
  } catch {
    throw new StructuredOutputError(`model output was not valid JSON: ${text.slice(0, 200)}`);
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
    throw new StructuredOutputError(`model output failed validation: ${detail}`);
  }
  return parsed.data;
}
