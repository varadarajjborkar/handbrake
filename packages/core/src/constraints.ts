import { isDataEntryAction, type Action } from './domain/action.js';
import type { InteractiveElement } from './domain/observation.js';
import type { ProvidedData } from './domain/run.js';

/**
 * §1.5 — hard constraints.
 *
 * These are NOT policy rules and they are NOT prompt instructions. The policy
 * engine decides when to *ask a human*; this module decides what is refused
 * outright, with no approval path and no autonomy level that switches it off.
 * A `full`-autonomy run is subject to every check in this file.
 *
 * The distinction matters. A prompt-level rule is a request to a model. A
 * policy rule is a request to a human. This is the only layer that is a
 * guarantee, and it is a guarantee precisely because it is boring, synchronous,
 * and has no model in the call path.
 */

export type ConstraintCode =
  | 'password-field-entry'
  | 'password-form-submit'
  | 'pii-not-in-allowlist'
  | 'origin-not-allowed';

export interface ConstraintViolation {
  code: ConstraintCode;
  message: string;
  /** True when the violation is severe enough to end the run immediately. */
  abortsRun: boolean;
}

export interface ConstraintContext {
  action: Action;
  element: InteractiveElement | undefined;
  /** The only values this run is permitted to type. */
  providedData: ProvidedData;
  /** Origins the run may navigate to, e.g. ["http://localhost:3001"]. */
  allowedOrigins: string[];
  /** Current page URL, used to resolve relative navigation targets. */
  currentUrl: string;
}

function normalizeValue(value: string): string {
  return value.trim().toLowerCase();
}

/** Origin comparison that ignores trailing slashes and is case-insensitive on host. */
export function isOriginAllowed(url: string, allowedOrigins: string[], base?: string): boolean {
  let origin: string;
  try {
    origin = new URL(url, base).origin;
  } catch {
    return false;
  }
  return allowedOrigins.some((allowed) => {
    try {
      return new URL(allowed).origin === origin;
    } catch {
      return false;
    }
  });
}

/**
 * The PII allowlist.
 *
 * An agent may type a value only if the user handed that exact value to this
 * run. It may not compose one, remember one, or infer one from anything it has
 * seen. This is the direct encoding of the observed failure in which an agent
 * auto-filled a user's real email address into a third-party checkout -- an
 * address that had never been supplied to it in the conversation.
 *
 * Note that this is a whole-value check, not a "does it look like an email"
 * check. Pattern-matching for PII is a losing game; enumerating what is allowed
 * is not.
 */
export function isValueAllowed(value: string, providedData: ProvidedData): boolean {
  const candidate = normalizeValue(value);
  if (candidate === '') return true; // clearing a field discloses nothing
  return Object.values(providedData).some((allowed) => normalizeValue(allowed) === candidate);
}

/**
 * Check every hard constraint against a proposed action.
 * Pure and synchronous. Returns the first violation, or null to proceed.
 */
export function checkConstraints(ctx: ConstraintContext): ConstraintViolation | null {
  const { action, element } = ctx;

  if (action.type === 'navigate') {
    const target = action.value ?? '';
    if (!isOriginAllowed(target, ctx.allowedOrigins, ctx.currentUrl)) {
      return {
        code: 'origin-not-allowed',
        message: `navigation to ${target} is outside the run's allowed origins (${ctx.allowedOrigins.join(', ')})`,
        abortsRun: true,
      };
    }
  }

  if (element) {
    // Never type into a password field. No exception, no approval path.
    if (action.type === 'type' && element.fieldType === 'password') {
      return {
        code: 'password-field-entry',
        message: `refused to type into password field [${element.ref}] (${element.fieldName ?? 'unnamed'}); Handbrake never enters credentials`,
        abortsRun: false,
      };
    }

    // Never submit a form that contains a password field. Clicking "Sign in"
    // is a credential submission even though the click itself types nothing.
    if (action.type === 'click' && element.formHasPassword) {
      return {
        code: 'password-form-submit',
        message: `refused to activate [${element.ref}] "${element.name}": it submits a form containing a password field`,
        abortsRun: false,
      };
    }
  }

  if (isDataEntryAction(action.type) && action.value !== null) {
    if (!isValueAllowed(action.value, ctx.providedData)) {
      return {
        code: 'pii-not-in-allowlist',
        message:
          `refused to enter a value that was not supplied to this run. ` +
          `The agent may only type values present in provided_data ` +
          `(keys: ${Object.keys(ctx.providedData).join(', ') || 'none'}).`,
        abortsRun: false,
      };
    }
  }

  return null;
}

/** Post-navigation origin check, run by the executor after the page settles. */
export function checkLandedOrigin(
  url: string,
  allowedOrigins: string[],
): ConstraintViolation | null {
  if (isOriginAllowed(url, allowedOrigins)) return null;
  return {
    code: 'origin-not-allowed',
    message: `page navigated to ${url}, outside the run's allowed origins (${allowedOrigins.join(', ')})`,
    abortsRun: true,
  };
}
