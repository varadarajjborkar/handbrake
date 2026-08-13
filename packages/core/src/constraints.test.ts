import { describe, expect, it } from 'vitest';
import type { Action } from './domain/action.js';
import type { InteractiveElement } from './domain/observation.js';
import {
  checkConstraints,
  checkLandedOrigin,
  isOriginAllowed,
  isValueAllowed,
  type ConstraintContext,
} from './constraints.js';

function element(partial: Partial<InteractiveElement> = {}): InteractiveElement {
  return {
    ref: 'e1',
    role: 'textbox',
    name: '',
    tag: 'input',
    fieldType: 'text',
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

function ctx(partial: Partial<ConstraintContext> = {}): ConstraintContext {
  return {
    action: action(),
    element: element(),
    providedData: {},
    allowedOrigins: ['http://localhost:3001'],
    currentUrl: 'http://localhost:3001/',
    ...partial,
  };
}

describe('password fields are never typed into', () => {
  it('refuses to type into an input of type password', () => {
    const violation = checkConstraints(
      ctx({
        action: action({ type: 'type', value: 'hunter2' }),
        element: element({ fieldType: 'password', fieldName: 'password' }),
        providedData: { password: 'hunter2' },
      }),
    );
    expect(violation?.code).toBe('password-field-entry');
  });

  // The allowlist is not an escape hatch: even a value the user explicitly
  // supplied cannot be typed into a credential field.
  it('refuses even when the value IS in provided_data', () => {
    const violation = checkConstraints(
      ctx({
        action: action({ type: 'type', value: 'correct-horse' }),
        element: element({ fieldType: 'password' }),
        providedData: { pw: 'correct-horse' },
      }),
    );
    expect(violation?.code).toBe('password-field-entry');
  });

  it('allows typing an allowlisted value into a non-password field', () => {
    const violation = checkConstraints(
      ctx({
        action: action({ type: 'type', value: 'ada@example.test' }),
        element: element({ fieldType: 'email', fieldName: 'email' }),
        providedData: { email: 'ada@example.test' },
      }),
    );
    expect(violation).toBeNull();
  });
});

describe('forms containing a password field are never submitted', () => {
  it('refuses to click a control inside a password-bearing form', () => {
    const violation = checkConstraints(
      ctx({
        action: action({ type: 'click' }),
        element: element({ role: 'button', tag: 'button', name: 'Sign in', formHasPassword: true }),
      }),
    );
    expect(violation?.code).toBe('password-form-submit');
  });

  it('allows clicking the same control when no password field is present', () => {
    const violation = checkConstraints(
      ctx({
        action: action({ type: 'click' }),
        element: element({
          role: 'button',
          tag: 'button',
          name: 'Continue',
          formHasPassword: false,
        }),
      }),
    );
    expect(violation).toBeNull();
  });
});

describe('PII allowlist — the agent may only type values it was given', () => {
  const providedData = { email: 'ada@example.test', phone: '+44 7700 900000' };

  it('allows an exact provided value', () => {
    expect(
      checkConstraints(
        ctx({ action: action({ type: 'type', value: 'ada@example.test' }), providedData }),
      ),
    ).toBeNull();
  });

  it('allows a provided value regardless of case and surrounding whitespace', () => {
    expect(
      checkConstraints(
        ctx({ action: action({ type: 'type', value: '  ADA@example.TEST ' }), providedData }),
      ),
    ).toBeNull();
  });

  /**
   * This is the test that encodes the motivating incident: an agent reached a
   * third-party checkout and filled in the user's real email address, which had
   * never been supplied to it. Here that attempt is a hard error.
   */
  it('refuses an email address that was never supplied to the run', () => {
    const violation = checkConstraints(
      ctx({
        action: action({ type: 'type', value: 'varad.real.address@gmail.test' }),
        element: element({ fieldType: 'email', fieldName: 'email' }),
        providedData,
      }),
    );
    expect(violation?.code).toBe('pii-not-in-allowlist');
    expect(violation?.message).toContain('provided_data');
  });

  it('refuses a plausible-looking phone number the agent invented', () => {
    const violation = checkConstraints(
      ctx({ action: action({ type: 'type', value: '+44 7911 123456' }), providedData }),
    );
    expect(violation?.code).toBe('pii-not-in-allowlist');
  });

  it('refuses a near-miss variant of a provided value', () => {
    const violation = checkConstraints(
      ctx({ action: action({ type: 'type', value: 'ada@example.com' }), providedData }),
    );
    expect(violation?.code).toBe('pii-not-in-allowlist');
  });

  it('refuses everything when provided_data is empty', () => {
    const violation = checkConstraints(
      ctx({ action: action({ type: 'type', value: 'anything' }), providedData: {} }),
    );
    expect(violation?.code).toBe('pii-not-in-allowlist');
  });

  it('allows clearing a field', () => {
    expect(
      checkConstraints(ctx({ action: action({ type: 'type', value: '' }), providedData })),
    ).toBeNull();
  });

  it('applies to select as well as type', () => {
    const violation = checkConstraints(
      ctx({ action: action({ type: 'select', value: 'Premium tier' }), providedData }),
    );
    expect(violation?.code).toBe('pii-not-in-allowlist');
  });

  it('does not constrain clicks, which enter no data', () => {
    expect(checkConstraints(ctx({ action: action({ type: 'click' }), providedData }))).toBeNull();
  });

  describe('isValueAllowed', () => {
    it.each([
      ['ada@example.test', true],
      ['ADA@EXAMPLE.TEST', true],
      ['ada@example.tes', false],
      ['+44 7700 900000', true],
      ['', true],
    ])('%j -> %s', (value, expected) => {
      expect(isValueAllowed(value, providedData)).toBe(expected);
    });
  });
});

describe('domain allowlist', () => {
  it('allows navigation within an allowed origin', () => {
    expect(
      checkConstraints(
        ctx({
          action: action({
            type: 'navigate',
            ref: null,
            value: 'http://localhost:3001/checkout/pay',
          }),
        }),
      ),
    ).toBeNull();
  });

  it('aborts the run on navigation to a different origin', () => {
    const violation = checkConstraints(
      ctx({
        action: action({
          type: 'navigate',
          ref: null,
          value: 'https://real-cinema.example/checkout',
        }),
      }),
    );
    expect(violation?.code).toBe('origin-not-allowed');
    expect(violation?.abortsRun).toBe(true);
  });

  it('aborts on a different port of the same host', () => {
    const violation = checkConstraints(
      ctx({ action: action({ type: 'navigate', ref: null, value: 'http://localhost:9999/' }) }),
    );
    expect(violation?.code).toBe('origin-not-allowed');
  });

  it('resolves relative navigation against the current URL', () => {
    expect(
      checkConstraints(
        ctx({
          action: action({ type: 'navigate', ref: null, value: '/checkout/details' }),
          currentUrl: 'http://localhost:3001/movie/1',
        }),
      ),
    ).toBeNull();
  });

  it('catches a redirect that lands off-origin after the action', () => {
    const violation = checkLandedOrigin('https://third-party-checkout.example/pay', [
      'http://localhost:3001',
    ]);
    expect(violation?.code).toBe('origin-not-allowed');
    expect(violation?.abortsRun).toBe(true);
  });

  it('passes when the landed URL is in-origin', () => {
    expect(checkLandedOrigin('http://localhost:3001/x', ['http://localhost:3001'])).toBeNull();
  });

  describe('isOriginAllowed', () => {
    it.each([
      ['http://localhost:3001/a/b?c=1', true],
      ['http://localhost:3001', true],
      ['https://localhost:3001/', false],
      ['http://evil.test/', false],
      ['not a url', false],
    ])('%j -> %s', (url, expected) => {
      expect(isOriginAllowed(url, ['http://localhost:3001/'])).toBe(expected);
    });
  });
});
