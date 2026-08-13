import { z } from 'zod';
import { severitySchema } from '../domain/run.js';

/**
 * A single predicate. Every field is a list, and a predicate object matches if
 * ANY entry in ANY of its populated fields matches -- this is what lets a rule
 * be written as a flat list of alternatives, the way default.yaml reads.
 */
export const predicateSchema = z
  .object({
    /** Whole-word/phrase match against the element's accessible name. */
    accessible_name: z.array(z.string()).optional(),
    /** Substring match against the current page URL. Always evaluated. */
    url_contains: z.array(z.string()).optional(),
    /** Whole-word/phrase match against the text surrounding the element. */
    near_text: z.array(z.string()).optional(),
    /** Exact match against an input's `type`. Data-entry actions only. */
    field_type: z.array(z.string()).optional(),
    /** Substring match against an input's name/id. Data-entry actions only. */
    field_name_contains: z.array(z.string()).optional(),
    /** Exact match against the proposed action's type. */
    action_type: z.array(z.string()).optional(),
    /** Exact match against the element's ARIA role. */
    role: z.array(z.string()).optional(),
  })
  .strict();
export type Predicate = z.infer<typeof predicateSchema>;

export type MatchNode =
  | { any: MatchNode[] }
  | { all: MatchNode[] }
  | { not: MatchNode }
  | Predicate;

/** Recursive so rules can nest; default.yaml only uses the flat `any` form. */
export const matchNodeSchema: z.ZodType<MatchNode> = z.lazy(() =>
  z.union([
    z.object({ any: z.array(matchNodeSchema) }).strict(),
    z.object({ all: z.array(matchNodeSchema) }).strict(),
    z.object({ not: matchNodeSchema }).strict(),
    predicateSchema,
  ]),
);

export const policyRuleSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  severity: severitySchema,
  match: matchNodeSchema,
  /** Set false to keep a rule in the file but stop it firing. */
  enabled: z.boolean().default(true),
});
export type PolicyRule = z.infer<typeof policyRuleSchema>;

export const policyDocumentSchema = z.object({
  version: z.literal(1),
  rules: z.array(policyRuleSchema),
});
export type PolicyDocument = z.infer<typeof policyDocumentSchema>;
