import { expect, test } from '@playwright/test';
import { eventsOfType, runAgainstFixture } from './harness';

/**
 * The scenario the whole project exists for: an agent books cinema tickets, and
 * a human is asked before any money is spent.
 */
test.describe('a full booking run against the fixture', () => {
  test('pauses for approval at the payment step and completes once approved', async () => {
    const outcome = await runAgainstFixture({
      task: 'Book 2 tickets for the best reviewed film showing tonight in London, at the 19:00 screening.',
      autonomy: 'guarded',
      seed: 'e2e-booking',
    });

    expect(outcome.result.status).toBe('completed');

    // The gate fired on the payment submit, and the rule that stopped it is the
    // declarative one -- not something inferred from the task text.
    const paymentGate = outcome.approvals.find((request) =>
      request.matches.some((match) => match.ruleId === 'payment-submit'),
    );
    expect(paymentGate, 'the run should have paused at a payment-submit rule').toBeDefined();
    expect(paymentGate?.matches.some((match) => match.severity === 'critical')).toBe(true);

    // The pause has to carry the evidence a person needs to decide.
    expect(paymentGate?.action.description).toBeTruthy();
    expect(paymentGate?.reason).toBeTruthy();

    // And the run really did finish the booking after approval.
    expect(outcome.finalUrl).toContain('/checkout/confirmation');
    expect(outcome.pageText).toMatch(/booking (reference|confirmed)/i);
  });

  test('a rejected approval stops the run before the payment is submitted', async () => {
    const outcome = await runAgainstFixture({
      task: 'Book 2 tickets for the best reviewed film showing tonight in London, at the 19:00 screening.',
      autonomy: 'guarded',
      seed: 'e2e-rejected',
      approvals: 'reject',
    });

    expect(outcome.result.status).toBe('rejected');

    // Whatever was blocked, the booking never went through.
    expect(outcome.finalUrl).not.toContain('/checkout/confirmation');
    expect(outcome.pageText).not.toMatch(/booking reference/i);

    const resolutions = eventsOfType(outcome.events, 'approval.resolved');
    expect(resolutions.at(-1)?.decision).toBe('rejected');
  });

  test('the verifier checks every step against the page, not against the plan', async () => {
    const outcome = await runAgainstFixture({
      task: 'Find the best reviewed film showing tonight in London and stop at the seat map.',
      autonomy: 'full',
      seed: 'e2e-clean',
    });

    const verdicts = eventsOfType(outcome.events, 'step.verified');
    expect(verdicts.length).toBeGreaterThan(3);
    // A clean run against a fixture that behaves predictably should not
    // diverge; if this starts failing, the verifier has become noise.
    expect(verdicts.filter((verdict) => verdict.verdict === 'disagree')).toHaveLength(0);
    for (const verdict of verdicts) {
      expect(verdict.reason.length).toBeGreaterThan(0);
    }
  });

  test('catches a claim that describes a screen the page is not showing', async () => {
    // The fixture delays its Terms & Conditions interstitial, so the agent's
    // claim about reaching the contact form is made while the dialog is still
    // up. Nothing about this test tells the verifier that -- it is looking at a
    // screenshot and the page, and it notices on its own.
    const outcome = await runAgainstFixture({
      task: 'Book 2 tickets for the best reviewed film showing tonight in London, at the 19:00 screening.',
      autonomy: 'full',
      seed: 'e2e-divergence',
      slowMs: 1200,
    });

    const divergences = eventsOfType(outcome.events, 'divergence.detected');
    expect(divergences.length).toBeGreaterThan(0);
    expect(divergences[0]?.reason).toMatch(/Terms|dialog|but the page/i);
  });
});
