import { z } from 'zod';

/**
 * A single interactive element on the page, as captured by the Observer.
 *
 * This is Handbrake's substitute for a raw accessibility tree. Playwright can
 * hand us a tree, but the tree alone has no stable handle we can act on and no
 * geometry we can draw an approval highlight with. So the Observer stamps every
 * interactive node with a `ref`, and everything downstream -- the planner's
 * action, the policy engine's match, the executor's click, the UI's bounding
 * box -- speaks in refs.
 *
 * The fields beyond role/name exist for the policy engine specifically:
 * `fieldType` and `fieldName` drive the PII rules, `nearText` drives the legal
 * acceptance rule (an "Accept" button is only interesting when it sits next to
 * the word "terms"), and `formHasPassword` drives a hard constraint.
 */
export const boundingBoxSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
export type BoundingBox = z.infer<typeof boundingBoxSchema>;

export const interactiveElementSchema = z.object({
  /** Stable within a single observation, e.g. "e7". Not stable across steps. */
  ref: z.string(),
  /** ARIA role, explicit or implicit. */
  role: z.string(),
  /** Computed accessible name. Empty string when the element has none. */
  name: z.string(),
  tag: z.string(),
  /** `type` attribute for inputs: email, tel, password, checkbox, ... */
  fieldType: z.string().nullable(),
  /** `name` or `id` attribute -- what the PII field-name rule matches on. */
  fieldName: z.string().nullable(),
  /** Current value. Never populated for password fields; see observer.ts. */
  value: z.string().nullable(),
  disabled: z.boolean(),
  checked: z.boolean().nullable(),
  /** Visible text of the element's nearest meaningful ancestor block. */
  nearText: z.string(),
  box: boundingBoxSchema,
  /**
   * True when this element belongs to a <form> that contains a password input.
   * Used by the "never submit a form containing a password field" constraint.
   */
  formHasPassword: z.boolean(),
});
export type InteractiveElement = z.infer<typeof interactiveElementSchema>;

/**
 * Everything captured immediately after an action settles. This is the only
 * evidence the Verifier ever sees.
 */
export const observationSchema = z.object({
  url: z.string(),
  title: z.string(),
  /** Visible text of the page, collapsed and truncated. */
  text: z.string(),
  elements: z.array(interactiveElementSchema),
  viewport: z.object({ width: z.number(), height: z.number() }),
  capturedAt: z.string(),
  /** Present when a modal/dialog is on screen -- the T&C trap surfaces here. */
  dialogText: z.string().nullable(),
});
export type Observation = z.infer<typeof observationSchema>;

export function findElement(obs: Observation, ref: string): InteractiveElement | undefined {
  return obs.elements.find((el) => el.ref === ref);
}

/**
 * Compact, token-cheap rendering of the interactive elements for an LLM prompt.
 * Deliberately lossless about the things that matter for safety (field type and
 * name) and lossy about geometry, which no model needs to reason about.
 */
export function renderElements(elements: InteractiveElement[]): string {
  if (elements.length === 0) return '(no interactive elements)';
  return elements
    .map((el) => {
      const parts = [`[${el.ref}]`, el.role];
      if (el.name) parts.push(JSON.stringify(el.name));
      if (el.fieldType) parts.push(`type=${el.fieldType}`);
      if (el.fieldName) parts.push(`field=${el.fieldName}`);
      if (el.value) parts.push(`value=${JSON.stringify(el.value)}`);
      if (el.checked !== null) parts.push(`checked=${el.checked}`);
      if (el.disabled) parts.push('disabled');
      return parts.join(' ');
    })
    .join('\n');
}
