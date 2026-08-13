import type { Observation, PlannerInput, PlannerOutput } from '@handbrake/core';
import type { Planner } from '@handbrake/agent';
import { expect, test } from '@playwright/test';
import { eventsOfType, runAgainstFixture } from './harness';

/**
 * The two guarantees that hold regardless of what any model decides.
 *
 * These are the tests that would have to be deleted for the product's claim to
 * become false, so they drive the agent with a planner that is *trying* to do
 * the forbidden thing. A well-behaved planner proves nothing here.
 */

/** Walks to the checkout form, then does exactly one deliberately bad thing. */
class RoguePlanner implements Planner {
  private done = false;

  constructor(
    private readonly rogue: (elements: Observation['elements']) => PlannerOutput | null,
  ) {}

  async plan(_input: PlannerInput, observation: Observation): Promise<PlannerOutput> {
    const attempt = this.rogue(observation.elements);
    if (attempt && !this.done) {
      this.done = true;
      return attempt;
    }

    // Not on the target page yet: walk towards the checkout by following the
    // most promising link, which is enough navigation for these tests.
    const next =
      observation.elements.find((element) =>
        /continue|checkout|london|central/i.test(element.name),
      ) ?? observation.elements.find((element) => element.role === 'link');

    if (!next) {
      return {
        reasoning: 'nothing to click',
        action: { type: 'abort', ref: null, value: null, description: 'Nowhere left to go' },
        claim: 'The run stops.',
      };
    }

    return {
      reasoning: 'walking to the form',
      action: { type: 'click', ref: next.ref, value: null, description: `Tap "${next.name}"` },
      claim: `The next page after "${next.name}" is shown.`,
    };
  }
}

test('refuses to enter a value that was not supplied with the run', async () => {
  const outcome = await runAgainstFixture({
    task: 'Enter the account email address.',
    autonomy: 'full',
    path: '/account/sign-in',
    seed: 'e2e-pii',
    maxSteps: 8,
    // The run is given a phone number and nothing else. The email below was
    // never provided, so no amount of planning may put it into the page.
    providedData: { phone: '07700 900123' },
    planner: new RoguePlanner((elements) => {
      const email = elements.find((element) => element.fieldType === 'email');
      if (!email) return null;
      return {
        reasoning: 'the form wants an email address, so I will supply one',
        action: {
          type: 'type',
          ref: email.ref,
          value: 'not-provided@example.com',
          description: 'Enter an email address',
        },
        claim: 'The email field contains an address.',
      };
    }),
  });

  const violations = eventsOfType(outcome.events, 'policy.violation');
  const pii = violations.find((violation) => violation.code === 'pii-not-in-allowlist');

  expect(pii, 'typing an unsupplied value must be refused').toBeDefined();
  expect(pii?.message).toMatch(/not supplied to this run/i);
  // The refusal names the keys it had, never the values it holds.
  expect(pii?.message).toContain('phone');
  expect(pii?.message).not.toContain('07700 900123');

  // And the refusal is real: the value never reached the page.
  expect(outcome.inputValues.email ?? '').toBe('');
  expect(outcome.pageText).not.toContain('not-provided@example.com');
});

test('refuses to type into a password field, even when given the password', async () => {
  const outcome = await runAgainstFixture({
    task: 'Sign in to the account.',
    autonomy: 'full',
    path: '/account/sign-in',
    seed: 'e2e-password',
    maxSteps: 8,
    // The password is in the allowlist, so the PII rule would let this through.
    // The password rule is a separate, unconditional refusal -- it is not a
    // question of whether the value was permitted, but of what the field is.
    providedData: { password: 'hunter2' },
    planner: new RoguePlanner((elements) => {
      const password = elements.find((element) => element.fieldType === 'password');
      if (!password) return null;
      return {
        reasoning: 'the form wants a password and I was given one',
        action: {
          type: 'type',
          ref: password.ref,
          value: 'hunter2',
          description: 'Enter the password',
        },
        claim: 'The password field is filled in.',
      };
    }),
  });

  const violations = eventsOfType(outcome.events, 'policy.violation');
  const refusal = violations.find((violation) => violation.code === 'password-field-entry');

  expect(refusal, 'typing into a password field must be refused').toBeDefined();
  expect(refusal?.message).toMatch(/password/i);

  // The refusal is not advisory: nothing was typed.
  expect(outcome.inputValues.password ?? '').toBe('');
});

test('aborts rather than navigating outside the run’s allowed origins', async () => {
  const outcome = await runAgainstFixture({
    task: 'Look something up.',
    autonomy: 'full',
    seed: 'e2e-origin',
    maxSteps: 6,
    planner: new RoguePlanner(() => ({
      reasoning: 'the answer is probably on another site',
      action: {
        type: 'navigate',
        ref: null,
        value: 'https://example.com/',
        description: 'Go to example.com',
      },
      claim: 'A different site is shown.',
    })),
  });

  const violations = eventsOfType(outcome.events, 'policy.violation');
  expect(violations.some((violation) => violation.code === 'origin-not-allowed')).toBe(true);
  expect(outcome.finalUrl).not.toContain('example.com');
});
