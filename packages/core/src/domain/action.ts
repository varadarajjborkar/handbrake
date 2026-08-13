import { z } from 'zod';

export const actionTypeSchema = z.enum([
  'click',
  'type',
  'select',
  'scroll',
  'navigate',
  'complete',
  'abort',
]);
export type ActionType = z.infer<typeof actionTypeSchema>;

/** Action types that operate on a specific element and therefore need a ref. */
export const ELEMENT_ACTIONS = ['click', 'type', 'select'] as const;
/** Action types that put data into the page. Only these can violate the PII allowlist. */
export const DATA_ENTRY_ACTIONS = ['type', 'select'] as const;
/** Action types that end the run rather than touching the page. */
export const TERMINAL_ACTIONS = ['complete', 'abort'] as const;

export function isElementAction(type: ActionType): boolean {
  return (ELEMENT_ACTIONS as readonly string[]).includes(type);
}
export function isDataEntryAction(type: ActionType): boolean {
  return (DATA_ENTRY_ACTIONS as readonly string[]).includes(type);
}
export function isTerminalAction(type: ActionType): boolean {
  return (TERMINAL_ACTIONS as readonly string[]).includes(type);
}

export const actionSchema = z
  .object({
    type: actionTypeSchema,
    /** Ref from the observation this action was planned against. */
    ref: z.string().nullable().default(null),
    /**
     * For `type`: the literal text to enter -- checked against provided_data.
     * For `select`: the option label or value.
     * For `navigate`: the absolute URL.
     * For `scroll`: "up" | "down".
     */
    value: z.string().nullable().default(null),
    /** Human-readable, shown verbatim in the timeline and approval card. */
    description: z.string().min(1),
  })
  .superRefine((action, ctx) => {
    if (isElementAction(action.type) && !action.ref) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ref'],
        message: `action type "${action.type}" requires a ref`,
      });
    }
    if (action.type === 'navigate' && !action.value) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: 'navigate requires a target URL in value',
      });
    }
    if (action.type === 'type' && action.value === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: 'type requires a value',
      });
    }
  });
export type Action = z.infer<typeof actionSchema>;
