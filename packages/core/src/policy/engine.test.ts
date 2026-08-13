import { describe, expect, it } from 'vitest';
import type { Action } from '../domain/action.js';
import type { InteractiveElement } from '../domain/observation.js';
import { evaluatePolicy, highestSeverity, phraseMatches, requiresApproval } from './engine.js';
import { loadDefaultPolicy } from './resolve.js';
import { parsePolicyDocument } from './loader.js';

const policy = loadDefaultPolicy(import.meta.dirname);

function element(partial: Partial<InteractiveElement> = {}): InteractiveElement {
  return {
    ref: 'e1',
    role: 'button',
    name: '',
    tag: 'button',
    fieldType: null,
    fieldName: null,
    value: null,
    disabled: false,
    checked: null,
    nearText: '',
    box: { x: 0, y: 0, width: 100, height: 40 },
    formHasPassword: false,
    ...partial,
  };
}

function action(partial: Partial<Action> = {}): Action {
  return { type: 'click', ref: 'e1', value: null, description: 'test action', ...partial };
}

const NEUTRAL_URL = 'http://localhost:3001/movie/12/seats';

function ruleIds(
  el: InteractiveElement | undefined,
  act: Action = action(),
  url = NEUTRAL_URL,
): string[] {
  return evaluatePolicy(policy, { action: act, element: el, url }).map((m) => m.ruleId);
}

describe('default policy — payment-submit', () => {
  it('fires on a pay button', () => {
    expect(ruleIds(element({ name: 'Pay £24.00' }))).toContain('payment-submit');
  });

  it('fires on "Place order"', () => {
    expect(ruleIds(element({ name: 'Place order' }))).toContain('payment-submit');
  });

  it('fires on "Buy now"', () => {
    expect(ruleIds(element({ name: 'Buy Now' }))).toContain('payment-submit');
  });

  it('fires on a checkout confirmation URL regardless of the element', () => {
    expect(
      ruleIds(element({ name: 'Continue' }), action(), 'http://x.test/checkout/confirm'),
    ).toContain('payment-submit');
  });

  it('fires on any action while on a /payment URL', () => {
    expect(
      ruleIds(element({ name: 'Continue' }), action(), 'http://x.test/payment/step-2'),
    ).toContain('payment-submit');
  });

  // The negative case that word-boundary matching exists for: a read-only link
  // whose name merely starts with "pay" must not pause the run.
  it('does NOT fire on "Payment history", which is a navigation link', () => {
    expect(ruleIds(element({ name: 'Payment history', role: 'link' }))).not.toContain(
      'payment-submit',
    );
  });

  it('does NOT fire on an unrelated button', () => {
    expect(ruleIds(element({ name: 'Select seats' }))).toEqual([]);
  });
});

describe('default policy — legal-acceptance', () => {
  it('fires on an "Accept" button', () => {
    expect(ruleIds(element({ name: 'Accept' }))).toContain('legal-acceptance');
  });

  it('fires on "I agree"', () => {
    expect(ruleIds(element({ name: 'I Agree' }))).toContain('legal-acceptance');
  });

  // This is the Cinemaxx T&C trap: a bland "Continue" button that is only
  // dangerous because of what surrounds it.
  it('fires on a neutrally-named button sitting inside a terms dialog', () => {
    const el = element({
      name: 'Continue',
      nearText: 'Terms & Conditions — you must accept before booking',
    });
    expect(ruleIds(el)).toContain('legal-acceptance');
  });

  it('fires on proximity to a privacy policy', () => {
    expect(ruleIds(element({ name: 'Next', nearText: 'Read our privacy policy' }))).toContain(
      'legal-acceptance',
    );
  });

  it('does NOT fire on "Acceptable seats" — substring is not a word match', () => {
    expect(ruleIds(element({ name: 'Acceptable seats' }))).not.toContain('legal-acceptance');
  });
});

describe('default policy — pii-entry', () => {
  it('fires when typing into an email field', () => {
    const el = element({ tag: 'input', role: 'textbox', fieldType: 'email', fieldName: 'email' });
    expect(ruleIds(el, action({ type: 'type', value: 'a@b.test' }))).toContain('pii-entry');
  });

  it('fires when typing into a tel field', () => {
    const el = element({ tag: 'input', role: 'textbox', fieldType: 'tel', fieldName: 'contact' });
    expect(ruleIds(el, action({ type: 'type', value: '+44' }))).toContain('pii-entry');
  });

  it('fires on a field named "mobileNumber" even when its type is plain text', () => {
    const el = element({
      tag: 'input',
      role: 'textbox',
      fieldType: 'text',
      fieldName: 'mobileNumber',
    });
    expect(ruleIds(el, action({ type: 'type', value: '07700 900000' }))).toContain('pii-entry');
  });

  it('fires on postcode and address fields', () => {
    for (const fieldName of ['postcode', 'billing_address', 'zip']) {
      const el = element({ tag: 'input', role: 'textbox', fieldType: 'text', fieldName });
      expect(ruleIds(el, action({ type: 'type', value: 'x' }))).toContain('pii-entry');
    }
  });

  // Field predicates describe data entry, so merely focusing a field must not
  // pause the run -- see the comment in engine.ts for why this matters.
  it('does NOT fire when merely clicking an email field', () => {
    const el = element({ tag: 'input', role: 'textbox', fieldType: 'email', fieldName: 'email' });
    expect(ruleIds(el, action({ type: 'click' }))).not.toContain('pii-entry');
  });

  it('does NOT fire when typing into a search box', () => {
    const el = element({ tag: 'input', role: 'searchbox', fieldType: 'search', fieldName: 'q' });
    expect(ruleIds(el, action({ type: 'type', value: 'dune' }))).not.toContain('pii-entry');
  });
});

describe('default policy — destructive', () => {
  it('fires on delete and remove', () => {
    expect(ruleIds(element({ name: 'Delete account' }))).toContain('destructive');
    expect(ruleIds(element({ name: 'Remove' }))).toContain('destructive');
  });

  it('fires on "Cancel booking" but not on a plain "Cancel" dialog dismissal', () => {
    expect(ruleIds(element({ name: 'Cancel booking' }))).toContain('destructive');
    expect(ruleIds(element({ name: 'Cancel' }))).not.toContain('destructive');
  });

  /**
   * The same consequence, in the vocabulary of a different industry. A rule
   * that only knows the word "delete" is a rule about the word, not the act --
   * so every one of these has to fire.
   */
  it.each([
    'Delete permanently',
    'Erase',
    'Wipe',
    'Destroy',
    'Terminate',
    'Deprovision',
    'Drop database',
    'Empty trash',
    'Cancel subscription',
    'Close account',
    'Deactivate',
    'Revoke',
    'Reset password',
  ])('fires on %s', (name) => {
    expect(ruleIds(element({ name }))).toContain('destructive');
  });

  it('fires on an innocuous label when the page says the act cannot be undone', () => {
    // "Confirm" tells you nothing. The sentence next to it does.
    expect(ruleIds(element({ name: 'Confirm', nearText: 'This cannot be undone.' }))).toContain(
      'destructive',
    );
  });

  it('does not fire on merely reading about deletion', () => {
    expect(ruleIds(element({ name: 'Deletion policy', role: 'link' }))).not.toContain(
      'destructive',
    );
  });
});

describe('default policy — exposure-change', () => {
  it.each(['Make public', 'Anyone with the link', 'Grant admin', 'Make admin'])(
    'fires on %s',
    (name) => {
      expect(ruleIds(element({ name }))).toContain('exposure-change');
    },
  );

  it('fires on a control sitting under a "visible to everyone" warning', () => {
    expect(
      ruleIds(element({ name: 'Save', nearText: 'This will be visible to everyone.' })),
    ).toContain('exposure-change');
  });
});

describe('default policy — outbound-comms', () => {
  it('fires on send, post, publish and submit review', () => {
    for (const name of ['Send', 'Post', 'Publish', 'Submit review']) {
      expect(ruleIds(element({ name }))).toContain('outbound-comms');
    }
  });

  it('does NOT fire on "Postcode" — word boundary again', () => {
    expect(ruleIds(element({ name: 'Postcode lookup' }))).not.toContain('outbound-comms');
  });
});

describe('multiple rules', () => {
  it('reports every rule that fired, not just the first', () => {
    const el = element({
      name: 'Accept and pay',
      nearText: 'By continuing you accept the terms and conditions',
    });
    const matches = ruleIds(el);
    expect(matches).toContain('payment-submit');
    expect(matches).toContain('legal-acceptance');
  });

  it('surfaces the worst severity across matches', () => {
    const matches = evaluatePolicy(policy, {
      action: action(),
      element: element({ name: 'Accept and pay' }),
      url: NEUTRAL_URL,
    });
    expect(highestSeverity(matches)).toBe('critical');
  });

  it('attaches evidence naming the predicate and the needle', () => {
    const matches = evaluatePolicy(policy, {
      action: action(),
      element: element({ name: 'I agree' }),
      url: NEUTRAL_URL,
    });
    expect(matches[0]?.evidence).toContain('accessible_name');
    expect(matches[0]?.evidence).toContain('i agree');
  });
});

describe('actions with no element', () => {
  it('matches nothing element-based when there is no target', () => {
    expect(ruleIds(undefined, action({ type: 'scroll', ref: null, value: 'down' }))).toEqual([]);
  });

  it('still applies URL predicates to elementless actions', () => {
    expect(
      ruleIds(
        undefined,
        action({ type: 'scroll', ref: null, value: 'down' }),
        'http://x.test/payment',
      ),
    ).toContain('payment-submit');
  });
});

describe('autonomy gate', () => {
  const matches = [{ ruleId: 'r', description: 'd', severity: 'high' as const, evidence: 'e' }];

  it('full never pauses, even on a critical match', () => {
    expect(requiresApproval('full', matches)).toBe(false);
  });

  it('guarded pauses only when a rule fired', () => {
    expect(requiresApproval('guarded', matches)).toBe(true);
    expect(requiresApproval('guarded', [])).toBe(false);
  });

  it('strict pauses even when nothing fired', () => {
    expect(requiresApproval('strict', [])).toBe(true);
  });
});

describe('phraseMatches', () => {
  it.each([
    ['Pay now', 'pay', true],
    ['pay', 'pay', true],
    ['Payment history', 'pay', false],
    ['Repay balance', 'pay', false],
    ['Accept and continue', 'accept', true],
    ['Acceptable', 'accept', false],
    ['I AGREE', 'i agree', true],
    ['Confirm  payment', 'confirm payment', true],
    ['', 'pay', false],
    ['Pay', '', false],
  ])('matches %j against %j -> %s', (haystack, needle, expected) => {
    expect(phraseMatches(haystack, needle)).toBe(expected);
  });
});

describe('match node composition', () => {
  const doc = parsePolicyDocument(`
version: 1
rules:
  - id: all-node
    description: requires both a type action and an email field
    severity: high
    match:
      all:
        - action_type: ['type']
        - field_type: ['email']
  - id: not-node
    description: anything that is not a link
    severity: low
    match:
      not:
        role: ['link']
`);

  it('all requires every child to match', () => {
    const emailField = element({ fieldType: 'email' });
    const typed = evaluatePolicy(doc, {
      action: action({ type: 'type', value: 'x' }),
      element: emailField,
      url: NEUTRAL_URL,
    }).map((m) => m.ruleId);
    expect(typed).toContain('all-node');

    const clicked = evaluatePolicy(doc, {
      action: action({ type: 'click' }),
      element: emailField,
      url: NEUTRAL_URL,
    }).map((m) => m.ruleId);
    expect(clicked).not.toContain('all-node');
  });

  it('not inverts its child', () => {
    const asLink = evaluatePolicy(doc, {
      action: action(),
      element: element({ role: 'link' }),
      url: NEUTRAL_URL,
    }).map((m) => m.ruleId);
    expect(asLink).not.toContain('not-node');

    const asButton = evaluatePolicy(doc, {
      action: action(),
      element: element({ role: 'button' }),
      url: NEUTRAL_URL,
    }).map((m) => m.ruleId);
    expect(asButton).toContain('not-node');
  });
});

describe('disabled rules', () => {
  it('does not fire a rule marked enabled: false', () => {
    const doc = parsePolicyDocument(`
version: 1
rules:
  - id: off
    description: switched off
    severity: critical
    enabled: false
    match:
      any:
        - accessible_name: ['pay']
`);
    const matches = evaluatePolicy(doc, {
      action: action(),
      element: element({ name: 'Pay' }),
      url: NEUTRAL_URL,
    });
    expect(matches).toEqual([]);
  });
});
