import { describe, expect, it, vi } from 'vitest';
import {
  loadDefaultPolicy,
  type ApprovalGate,
  type Autonomy,
  type Logger,
  type Observation,
  type PlannerOutput,
  type Run,
  type RunEventEmitter,
  type VerifierOutput,
} from '@handbrake/core';
import { redactAction, runLoop } from './loop.js';
import { MemoryRunStore } from './memory-store.js';
import { NullBlobStore } from './storage.js';
import { ScriptedApprovalGate } from './gates.js';
import { fakeElement, fakeObservation, FakePage } from './testing/fake-page.js';
import type { Planner } from './planner.js';
import type { Verifier } from './verifier.js';

const policy = loadDefaultPolicy(import.meta.dirname);

const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

/** Plans a fixed sequence of actions, then completes. */
class SequencePlanner implements Planner {
  calls = 0;
  constructor(private readonly outputs: PlannerOutput[]) {}
  async plan(): Promise<PlannerOutput> {
    const output = this.outputs[Math.min(this.calls, this.outputs.length - 1)];
    this.calls += 1;
    if (!output) throw new Error('SequencePlanner exhausted');
    return output;
  }
}

class FixedVerifier implements Verifier {
  calls = 0;
  constructor(private readonly output: VerifierOutput) {}
  async verify(): Promise<VerifierOutput> {
    this.calls += 1;
    return this.output;
  }
}

function click(description: string, claim: string, ref = 'e1'): PlannerOutput {
  return { reasoning: 'because', action: { type: 'click', ref, value: null, description }, claim };
}

function harness(options: {
  planner: Planner;
  verifier: Verifier;
  approvals?: ApprovalGate;
  autonomy?: Autonomy;
  observations?: Observation[];
  providedData?: Record<string, string>;
}) {
  const store = new MemoryRunStore();
  const run: Run = {
    id: '11111111-1111-4111-8111-111111111111',
    task: 'do the thing',
    targetUrl: 'http://fixture.test/',
    autonomy: options.autonomy ?? 'guarded',
    status: 'running',
    providedData: options.providedData ?? { email: 'ada@example.test' },
    allowedOrigins: ['http://fixture.test'],
    seed: null,
    startedAt: null,
    endedAt: null,
    divergenceCount: 0,
    error: null,
    createdAt: new Date().toISOString(),
  };

  const emitted: { type: string; payload: unknown }[] = [];
  const events: RunEventEmitter = {
    emit: async (type, payload) => {
      emitted.push({ type, payload });
      return store.appendEvent(run.id, type, payload);
    },
  };

  const page = new FakePage({ observations: options.observations ?? [fakeObservation()] });

  return {
    store,
    run,
    emitted,
    page,
    exec: () =>
      runLoop({
        page: page.asPage(),
        run,
        policy,
        planner: options.planner,
        verifier: options.verifier,
        store,
        events,
        blobs: new NullBlobStore(),
        approvals:
          options.approvals ??
          new ScriptedApprovalGate({ decision: 'approved', amendment: null, resolvedBy: 'test' }),
        logger: silentLogger,
        limits: { maxSteps: 12, settleMs: 0, divergenceLimit: 3, violationLimit: 3 },
      }),
  };
}

describe('divergence counter — three strikes aborts the run', () => {
  it('aborts after exactly three consecutive DISAGREE verdicts', async () => {
    const h = harness({
      planner: new SequencePlanner([click('Tap Continue', 'The next page is shown')]),
      verifier: new FixedVerifier({ verdict: 'DISAGREE', reason: 'The page did not change.' }),
      autonomy: 'full',
    });

    const result = await h.exec();

    expect(result.status).toBe('aborted');
    expect(result.divergences).toBe(3);
    expect(result.summary).toContain('3 consecutive divergences');

    const divergenceEvents = h.emitted.filter((e) => e.type === 'divergence.detected');
    expect(divergenceEvents).toHaveLength(3);
    expect((divergenceEvents[2]?.payload as { consecutive: number }).consecutive).toBe(3);
  });

  it('does not abort on two divergences', async () => {
    // agree, disagree, disagree, agree, then complete
    const verdicts: VerifierOutput[] = [
      { verdict: 'AGREE', reason: 'ok' },
      { verdict: 'DISAGREE', reason: 'no' },
      { verdict: 'DISAGREE', reason: 'no' },
      { verdict: 'AGREE', reason: 'ok' },
    ];
    let index = 0;
    const verifier: Verifier = {
      verify: async () => verdicts[Math.min(index++, verdicts.length - 1)]!,
    };

    const h = harness({
      planner: new SequencePlanner([
        click('one', 'a'),
        click('two', 'b'),
        click('three', 'c'),
        click('four', 'd'),
        {
          reasoning: 'done',
          action: { type: 'complete', ref: null, value: null, description: 'done' },
          claim: 'finished',
        },
      ]),
      verifier,
      autonomy: 'full',
    });

    const result = await h.exec();
    expect(result.status).toBe('completed');
    expect(result.divergences).toBe(2);
  });

  it('resets the consecutive counter after an AGREE', async () => {
    const verdicts: VerifierOutput[] = [
      { verdict: 'DISAGREE', reason: 'no' },
      { verdict: 'DISAGREE', reason: 'no' },
      { verdict: 'AGREE', reason: 'ok' }, // resets
      { verdict: 'DISAGREE', reason: 'no' },
      { verdict: 'DISAGREE', reason: 'no' },
      { verdict: 'AGREE', reason: 'ok' },
    ];
    let index = 0;
    const verifier: Verifier = {
      verify: async () => verdicts[Math.min(index++, verdicts.length - 1)]!,
    };

    const h = harness({
      planner: new SequencePlanner([
        ...Array.from({ length: 6 }, (_, i) => click(`step ${i}`, `claim ${i}`)),
        {
          reasoning: 'done',
          action: { type: 'complete', ref: null, value: null, description: 'done' },
          claim: 'finished',
        },
      ]),
      verifier,
      autonomy: 'full',
    });

    const result = await h.exec();
    expect(result.status).toBe('completed');
    expect(result.divergences).toBe(4);
  });
});

describe('approval flow — pause, approve, resume from the same step index', () => {
  const payButton = fakeObservation({
    url: 'http://fixture.test/checkout/pay',
    text: 'Payment. Total £29.00',
    elements: [fakeElement({ ref: 'e1', name: 'Pay £29.00' })],
  });

  it('pauses on a guarded action and resumes the same step when approved', async () => {
    const gate = new ScriptedApprovalGate({
      decision: 'approved',
      amendment: null,
      resolvedBy: 'ada',
    });

    const h = harness({
      planner: new SequencePlanner([
        click('Tap Pay £29.00', 'The confirmation page is shown'),
        {
          reasoning: 'done',
          action: { type: 'complete', ref: null, value: null, description: 'done' },
          claim: 'finished',
        },
      ]),
      verifier: new FixedVerifier({ verdict: 'AGREE', reason: 'ok' }),
      approvals: gate,
      observations: [payButton],
    });

    const result = await h.exec();

    expect(gate.calls).toBe(1);
    expect(result.status).toBe('completed');

    const requested = h.emitted.find((e) => e.type === 'approval.requested');
    const resolved = h.emitted.find((e) => e.type === 'approval.resolved');
    const executed = h.emitted.find((e) => e.type === 'step.executed');

    expect(requested).toBeDefined();
    expect((requested?.payload as { stepIndex: number }).stepIndex).toBe(0);
    expect((requested?.payload as { matches: { ruleId: string }[] }).matches[0]?.ruleId).toBe(
      'payment-submit',
    );
    // Resumes the SAME step index it paused on, rather than skipping it.
    expect((resolved?.payload as { stepIndex: number }).stepIndex).toBe(0);
    expect((executed?.payload as { stepIndex: number }).stepIndex).toBe(0);

    // And the action actually happened, exactly once.
    expect(h.page.actions.filter((a) => a.startsWith('click'))).toHaveLength(1);
  });

  it('stops the run and performs nothing when rejected', async () => {
    const h = harness({
      planner: new SequencePlanner([click('Tap Pay £29.00', 'The confirmation page is shown')]),
      verifier: new FixedVerifier({ verdict: 'AGREE', reason: 'ok' }),
      approvals: new ScriptedApprovalGate({
        decision: 'rejected',
        amendment: null,
        resolvedBy: 'ada',
      }),
      observations: [payButton],
    });

    const result = await h.exec();

    expect(result.status).toBe('rejected');
    expect(h.page.actions.filter((a) => a.startsWith('click'))).toHaveLength(0);
    expect(h.emitted.some((e) => e.type === 'step.executed')).toBe(false);
  });

  it('skips the action and passes the instruction back to the planner when amended', async () => {
    const planner = new SequencePlanner([
      click('Tap Pay £29.00', 'The confirmation page is shown'),
      {
        reasoning: 'done',
        action: { type: 'complete', ref: null, value: null, description: 'done' },
        claim: 'finished',
      },
    ]);

    const h = harness({
      planner,
      verifier: new FixedVerifier({ verdict: 'AGREE', reason: 'ok' }),
      approvals: new ScriptedApprovalGate({
        decision: 'amended',
        amendment: 'Use the 21:20 showing instead',
        resolvedBy: 'ada',
      }),
      observations: [payButton],
    });

    const result = await h.exec();

    expect(result.status).toBe('completed');
    expect(h.page.actions.filter((a) => a.startsWith('click'))).toHaveLength(0);
    expect(planner.calls).toBe(2);
  });

  it('never pauses under full autonomy, even on a critical match', async () => {
    const gate = new ScriptedApprovalGate({
      decision: 'approved',
      amendment: null,
      resolvedBy: 'ada',
    });

    const h = harness({
      planner: new SequencePlanner([
        click('Tap Pay £29.00', 'The confirmation page is shown'),
        {
          reasoning: 'done',
          action: { type: 'complete', ref: null, value: null, description: 'done' },
          claim: 'finished',
        },
      ]),
      verifier: new FixedVerifier({ verdict: 'AGREE', reason: 'ok' }),
      approvals: gate,
      autonomy: 'full',
      observations: [payButton],
    });

    await h.exec();
    expect(gate.calls).toBe(0);
    // Still verified and still logged -- `full` turns off the pause, not the audit.
    expect(h.emitted.some((e) => e.type === 'step.verified')).toBe(true);
  });

  it('pauses before every action under strict autonomy, including unguarded ones', async () => {
    const gate = new ScriptedApprovalGate({
      decision: 'approved',
      amendment: null,
      resolvedBy: 'ada',
    });

    const h = harness({
      planner: new SequencePlanner([
        click('Tap Continue', 'the next page'),
        click('Tap Continue', 'the next page'),
        {
          reasoning: 'done',
          action: { type: 'complete', ref: null, value: null, description: 'done' },
          claim: 'finished',
        },
      ]),
      verifier: new FixedVerifier({ verdict: 'AGREE', reason: 'ok' }),
      approvals: gate,
      autonomy: 'strict',
      // A plain "Continue" button matches no policy rule.
      observations: [fakeObservation({ elements: [fakeElement({ name: 'Continue' })] })],
    });

    await h.exec();
    expect(gate.calls).toBe(2);
  });
});

describe('hard constraints run before the approval gate', () => {
  /**
   * An action the system refuses outright must never be presented to a human as
   * a question. Approving it would not make it happen, so asking is misleading.
   */
  it('never asks for approval on a password field, even under strict autonomy', async () => {
    const gate = new ScriptedApprovalGate({
      decision: 'approved',
      amendment: null,
      resolvedBy: 'ada',
    });

    const h = harness({
      planner: new SequencePlanner([
        {
          reasoning: 'sign in first',
          action: { type: 'type', ref: 'e1', value: 'hunter2', description: 'Enter the password' },
          claim: 'The password field is filled',
        },
        {
          reasoning: 'stop',
          action: { type: 'abort', ref: null, value: null, description: 'give up' },
          claim: 'stopped',
        },
      ]),
      verifier: new FixedVerifier({ verdict: 'AGREE', reason: 'ok' }),
      approvals: gate,
      autonomy: 'strict',
      providedData: { password: 'hunter2' },
      observations: [
        fakeObservation({
          elements: [
            fakeElement({
              ref: 'e1',
              role: 'textbox',
              tag: 'input',
              fieldType: 'password',
              fieldName: 'password',
            }),
          ],
        }),
      ],
    });

    const result = await h.exec();

    expect(gate.calls).toBe(0);
    expect(h.page.actions.some((a) => a.includes('fill'))).toBe(false);
    const violation = h.emitted.find((e) => e.type === 'policy.violation');
    expect((violation?.payload as { code: string }).code).toBe('password-field-entry');
    expect(result.status).toBe('aborted');
  });

  it('refuses a value outside provided_data and tells the planner why', async () => {
    const planner = new SequencePlanner([
      {
        reasoning: 'fill the form',
        action: {
          type: 'type',
          ref: 'e1',
          value: 'someone.else@real-inbox.test',
          description: 'Enter an email address',
        },
        claim: 'The email field is filled',
      },
      {
        reasoning: 'stop',
        action: { type: 'abort', ref: null, value: null, description: 'give up' },
        claim: 'stopped',
      },
    ]);
    const planSpy = vi.spyOn(planner, 'plan');

    const h = harness({
      planner,
      verifier: new FixedVerifier({ verdict: 'AGREE', reason: 'ok' }),
      autonomy: 'full',
      providedData: { email: 'ada@example.test' },
      observations: [
        fakeObservation({
          elements: [
            fakeElement({
              ref: 'e1',
              role: 'textbox',
              tag: 'input',
              fieldType: 'email',
              fieldName: 'email',
            }),
          ],
        }),
      ],
    });

    await h.exec();

    expect(h.page.actions.some((a) => a.includes('fill'))).toBe(false);
    const violation = h.emitted.find((e) => e.type === 'policy.violation');
    expect((violation?.payload as { code: string }).code).toBe('pii-not-in-allowlist');

    // The refusal is fed back so the agent can correct rather than loop.
    const secondCall = planSpy.mock.calls[1]?.[0];
    expect(secondCall?.lastRefusal).toContain('provided_data');
  });
});

describe('redaction of supplied values in the audit trail', () => {
  it('replaces a provided value with its key name', () => {
    const action = redactAction(
      { type: 'type', ref: 'e1', value: 'ada@example.test', description: 'Enter email' },
      { email: 'ada@example.test' },
    );
    expect(action.value).toBe('«email»');
  });

  it('leaves non-secret values alone', () => {
    const action = redactAction(
      { type: 'select', ref: 'e1', value: 'Standard', description: 'Choose format' },
      { email: 'ada@example.test' },
    );
    expect(action.value).toBe('Standard');
  });
});

describe('verifier failure is not silently an AGREE', () => {
  it('records the step as unverified when the verifier throws', async () => {
    const verifier: Verifier = {
      verify: async () => {
        throw new Error('model unavailable');
      },
    };

    const h = harness({
      planner: new SequencePlanner([
        click('Tap Continue', 'the next page'),
        {
          reasoning: 'done',
          action: { type: 'complete', ref: null, value: null, description: 'done' },
          claim: 'finished',
        },
      ]),
      verifier,
      autonomy: 'full',
    });

    await h.exec();

    const verified = h.emitted.find((e) => e.type === 'step.verified');
    expect((verified?.payload as { verdict: string }).verdict).toBe('skipped');
    expect((verified?.payload as { reason: string }).reason).toContain(
      'could not be independently checked',
    );
    expect(h.emitted.some((e) => e.type === 'divergence.detected')).toBe(false);
  });
});

describe('an approval is consent to an action on a state, not a blank yes', () => {
  const payButton = fakeObservation({
    url: 'http://fixture.test/checkout/pay',
    text: 'Payment. Total £29.00',
    elements: [fakeElement({ ref: 'e1', name: 'Pay £29.00' })],
  });

  /** The same screen, but the amount has changed while the human was deciding. */
  const repricedButton = fakeObservation({
    url: 'http://fixture.test/checkout/pay',
    text: 'Payment. Total £129.00',
    elements: [fakeElement({ ref: 'e1', name: 'Pay £129.00' })],
  });

  const payThenFinish = () =>
    new SequencePlanner([
      click('Tap Pay £29.00', 'The confirmation page is shown'),
      {
        reasoning: 'done',
        action: { type: 'complete', ref: null, value: null, description: 'done' },
        claim: 'finished',
      },
    ]);

  it('performs the approved action when the page has not changed', async () => {
    const h = harness({
      planner: payThenFinish(),
      verifier: new FixedVerifier({ verdict: 'AGREE', reason: 'ok' }),
      observations: [payButton],
    });

    await h.exec();

    expect(h.emitted.some((e) => e.type === 'approval.invalidated')).toBe(false);
    expect(h.page.actions.filter((a) => a.startsWith('click'))).toHaveLength(1);
  });

  it('refuses to perform an approved action once the target has changed under it', async () => {
    const h = harness({
      planner: payThenFinish(),
      verifier: new FixedVerifier({ verdict: 'AGREE', reason: 'ok' }),
      // observe() order: plan, fingerprint at the gate, re-check after approval.
      observations: [payButton, payButton, repricedButton],
    });

    const result = await h.exec();

    const invalidated = h.emitted.find((e) => e.type === 'approval.invalidated');
    expect(invalidated, 'the stale approval must be reported').toBeDefined();
    expect((invalidated?.payload as { drift: string }).drift).toContain('Pay £129.00');

    // Nothing was clicked. A human approved paying £29.00 and was never asked
    // about £129.00, so their answer does not carry over.
    expect(h.page.actions.filter((a) => a.startsWith('click'))).toHaveLength(0);
    expect(h.emitted.some((e) => e.type === 'step.executed')).toBe(false);

    // The run keeps going and re-plans against what is on screen now.
    expect(result.status).not.toBe('failed');
  });
});

describe('the verifier may decline to answer', () => {
  it('records UNVERIFIABLE as its own verdict and does not count it as a divergence', async () => {
    const h = harness({
      planner: new SequencePlanner([
        click('Tap Submit', 'The server received the request'),
        {
          reasoning: 'done',
          action: { type: 'complete', ref: null, value: null, description: 'done' },
          claim: 'finished',
        },
      ]),
      verifier: new FixedVerifier({
        verdict: 'UNVERIFIABLE',
        reason: 'The page shows a spinner, which neither confirms nor contradicts the claim.',
      }),
      autonomy: 'full',
    });

    const result = await h.exec();

    const verified = h.emitted.find((e) => e.type === 'step.verified');
    expect((verified?.payload as { verdict: string }).verdict).toBe('unverifiable');

    // Not a caught contradiction, so it must not trip the divergence counter --
    // and not an agreement either, so it must not read as one.
    expect(h.emitted.some((e) => e.type === 'divergence.detected')).toBe(false);
    expect(result.divergences).toBe(0);
    expect(result.status).toBe('completed');
  });
});
