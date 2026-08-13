import { isDataEntryAction, type Action } from '../domain/action.js';
import type { InteractiveElement } from '../domain/observation.js';
import type { PolicyMatch } from '../domain/run.js';
import type { MatchNode, PolicyDocument, PolicyRule, Predicate } from './types.js';

/**
 * Everything the engine is allowed to look at. Note that the task string is not
 * here, and neither is the planner's reasoning: a rule can never be talked out
 * of firing by how the request was worded. That is the point of §1.4 being
 * declarative rather than inferred.
 */
export interface PolicyContext {
  action: Action;
  /** The element the action targets, if it targets one. */
  element: InteractiveElement | undefined;
  /** URL of the page the action is about to be performed on. */
  url: string;
}

interface PredicateHit {
  field: string;
  needle: string;
  haystack: string;
}

function normalize(input: string): string {
  return input.toLowerCase().replace(/\s+/g, ' ').trim();
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Phrase matching with word boundaries, not naive `includes`.
 *
 * This matters more than it looks. `includes('pay')` fires on "Payment history"
 * -- a read-only navigation link -- and a gate that pauses on harmless links is
 * a gate people switch off. Word-boundary matching keeps "Pay now" guarded and
 * lets "Payment history" through.
 */
export function phraseMatches(haystack: string, needle: string): boolean {
  const h = normalize(haystack);
  const n = normalize(needle);
  if (!h || !n) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(n)}($|[^\\p{L}\\p{N}])`, 'iu').test(h);
}

function substringMatches(haystack: string, needle: string): boolean {
  return normalize(haystack).includes(normalize(needle));
}

function evaluatePredicate(predicate: Predicate, ctx: PolicyContext): PredicateHit | null {
  const el = ctx.element;

  // URL predicates are context, not element state, so they are always live.
  for (const needle of predicate.url_contains ?? []) {
    if (substringMatches(ctx.url, needle)) {
      return { field: 'url_contains', needle, haystack: ctx.url };
    }
  }

  for (const needle of predicate.action_type ?? []) {
    if (normalize(ctx.action.type) === normalize(needle)) {
      return { field: 'action_type', needle, haystack: ctx.action.type };
    }
  }

  if (!el) return null;

  for (const needle of predicate.accessible_name ?? []) {
    if (phraseMatches(el.name, needle)) {
      return { field: 'accessible_name', needle, haystack: el.name };
    }
  }

  for (const needle of predicate.near_text ?? []) {
    if (phraseMatches(el.nearText, needle)) {
      return { field: 'near_text', needle, haystack: el.nearText };
    }
  }

  for (const needle of predicate.role ?? []) {
    if (normalize(el.role) === normalize(needle)) {
      return { field: 'role', needle, haystack: el.role };
    }
  }

  // Field predicates describe *entering data*. Clicking into an email box is
  // not disclosing an email address, and pausing on focus would train users to
  // click through approvals -- the exact habit this project exists to prevent.
  // So these two only fire on actions that actually put data into the page.
  if (isDataEntryAction(ctx.action.type)) {
    for (const needle of predicate.field_type ?? []) {
      if (el.fieldType && normalize(el.fieldType) === normalize(needle)) {
        return { field: 'field_type', needle, haystack: el.fieldType };
      }
    }
    for (const needle of predicate.field_name_contains ?? []) {
      if (el.fieldName && substringMatches(el.fieldName, needle)) {
        return { field: 'field_name_contains', needle, haystack: el.fieldName };
      }
    }
  }

  return null;
}

function evaluateNode(node: MatchNode, ctx: PolicyContext): PredicateHit | null {
  if ('any' in node && Array.isArray(node.any)) {
    for (const child of node.any) {
      const hit = evaluateNode(child, ctx);
      if (hit) return hit;
    }
    return null;
  }
  if ('all' in node && Array.isArray(node.all)) {
    let last: PredicateHit | null = null;
    for (const child of node.all) {
      last = evaluateNode(child, ctx);
      if (!last) return null;
    }
    return last;
  }
  if ('not' in node) {
    const hit = evaluateNode(node.not, ctx);
    return hit ? null : { field: 'not', needle: '-', haystack: '-' };
  }
  return evaluatePredicate(node as Predicate, ctx);
}

function describeHit(hit: PredicateHit): string {
  if (hit.field === 'not') return 'negated match satisfied';
  const excerpt = hit.haystack.length > 80 ? `${hit.haystack.slice(0, 77)}...` : hit.haystack;
  return `${hit.field} matched "${hit.needle}" in "${excerpt}"`;
}

/** Evaluate a single rule. Exported for table-driven tests. */
export function evaluateRule(rule: PolicyRule, ctx: PolicyContext): PolicyMatch | null {
  if (!rule.enabled) return null;
  const hit = evaluateNode(rule.match, ctx);
  if (!hit) return null;
  return {
    ruleId: rule.id,
    description: rule.description,
    severity: rule.severity,
    evidence: describeHit(hit),
  };
}

/**
 * Evaluate every rule in the document. Pure: no I/O, no clock, no randomness --
 * which is why this can be exhaustively table-tested before an LLM is anywhere
 * near the codebase.
 */
export function evaluatePolicy(doc: PolicyDocument, ctx: PolicyContext): PolicyMatch[] {
  return doc.rules
    .map((rule) => evaluateRule(rule, ctx))
    .filter((match): match is PolicyMatch => match !== null);
}

const SEVERITY_ORDER = { low: 0, medium: 1, high: 2, critical: 3 } as const;

export function highestSeverity(matches: PolicyMatch[]): PolicyMatch['severity'] {
  return matches.reduce<PolicyMatch['severity']>(
    (worst, m) => (SEVERITY_ORDER[m.severity] > SEVERITY_ORDER[worst] ? m.severity : worst),
    'low',
  );
}

/**
 * The autonomy gate. Kept next to the engine so the decision to pause is one
 * readable function rather than an `if` scattered through the run loop.
 */
export function requiresApproval(
  autonomy: 'full' | 'guarded' | 'strict',
  matches: PolicyMatch[],
): boolean {
  switch (autonomy) {
    case 'full':
      return false;
    case 'strict':
      return true;
    case 'guarded':
      return matches.length > 0;
  }
}
