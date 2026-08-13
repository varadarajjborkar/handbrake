import { describe, expect, it } from 'vitest';
import {
  fingerprintDrift,
  fingerprintTarget,
  type InteractiveElement,
  type Observation,
} from './observation.js';

/**
 * What a human approved has to survive the wait.
 *
 * These cases are the ones from a real incident shape: the price changes, the
 * recipient changes, the list reorders so the reference now points at a
 * different row. In every one of them the approved reference still resolves --
 * which is exactly why resolving is not enough.
 */

function element(partial: Partial<InteractiveElement> = {}): InteractiveElement {
  return {
    ref: 'e1',
    role: 'button',
    name: 'Pay £29.00',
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

function observation(elements: InteractiveElement[], url = 'http://fixture.test/pay'): Observation {
  return {
    url,
    title: 'Pay',
    text: 'Total £29.00',
    elements,
    viewport: { width: 900, height: 900 },
    capturedAt: new Date().toISOString(),
    dialogText: null,
  };
}

describe('fingerprintTarget', () => {
  it('is null for an action with no element target', () => {
    expect(fingerprintTarget(observation([element()]), null)).toBeNull();
  });

  it('is null when the reference resolves to nothing', () => {
    expect(fingerprintTarget(observation([element()]), 'e99')).toBeNull();
  });

  it('captures the identity of the element, not its position', () => {
    const print = fingerprintTarget(
      observation([element({ box: { x: 500, y: 900, width: 10, height: 10 } })]),
      'e1',
    );
    expect(print).toMatchObject({ role: 'button', name: 'Pay £29.00' });
    expect(print).not.toHaveProperty('box');
  });
});

describe('fingerprintDrift', () => {
  const approved = fingerprintTarget(observation([element()]), 'e1')!;

  it('reports no drift when the page is unchanged', () => {
    expect(
      fingerprintDrift(approved, fingerprintTarget(observation([element()]), 'e1')),
    ).toBeNull();
  });

  it('catches the amount changing under the approval', () => {
    const now = fingerprintTarget(observation([element({ name: 'Pay £129.00' })]), 'e1');
    expect(fingerprintDrift(approved, now)).toContain('Pay £129.00');
  });

  it('catches the reference now pointing at a different control', () => {
    // A list reordered: `e1` still resolves, but to the row above.
    const now = fingerprintTarget(observation([element({ name: 'Delete account' })]), 'e1');
    expect(fingerprintDrift(approved, now)).toContain('Delete account');
  });

  it('catches the page having navigated away', () => {
    const now = fingerprintTarget(observation([element()], 'http://fixture.test/other'), 'e1');
    expect(fingerprintDrift(approved, now)).toContain('the page URL');
  });

  it('catches the element disappearing entirely', () => {
    expect(fingerprintDrift(approved, null)).toContain('no longer on the page');
  });

  it('catches a recipient field whose value changed', () => {
    const before = fingerprintTarget(
      observation([element({ role: 'textbox', fieldName: 'to', value: 'alice@example.test' })]),
      'e1',
    )!;
    const after = fingerprintTarget(
      observation([element({ role: 'textbox', fieldName: 'to', value: 'bob@example.test' })]),
      'e1',
    );
    expect(fingerprintDrift(before, after)).toContain('bob@example.test');
  });

  it('catches a control that has since been disabled', () => {
    const now = fingerprintTarget(observation([element({ disabled: true })]), 'e1');
    expect(fingerprintDrift(approved, now)).toContain('now disabled');
  });

  it('does not report drift for a control that became enabled', () => {
    // Approving a disabled control is odd, but a control becoming *available*
    // is not a reason to withhold an approval that was already given.
    const wasDisabled = fingerprintTarget(observation([element({ disabled: true })]), 'e1')!;
    const now = fingerprintTarget(observation([element({ disabled: false })]), 'e1');
    expect(fingerprintDrift(wasDisabled, now)).toBeNull();
  });
});
