import { SpanStatusCode, trace } from '@opentelemetry/api';
import type { Page } from 'playwright';
import {
  evaluatePolicy,
  findElement,
  fingerprintDrift,
  fingerprintTarget,
  highestSeverity,
  isTerminalAction,
  nowIso,
  renderElements,
  requiresApproval,
  truncate,
  type Action,
  type ApprovalGate,
  type BlobStore,
  type Logger,
  type Observation,
  type PlannerHistoryEntry,
  type PolicyDocument,
  type PolicyMatch,
  type Run,
  type RunEventEmitter,
  type RunStore,
  type Step,
  type TargetFingerprint,
  type Verdict,
} from '@handbrake/core';
import { Executor } from './executor.js';
import { captureScreenshot, focusTargetForApproval, observe } from './observer.js';
import { resolvePlaceholders, type Planner } from './planner.js';
import { screenshotKey } from './storage.js';
import type { Verifier } from './verifier.js';

const tracer = trace.getTracer('handbrake.loop');

export interface RunLoopDeps {
  page: Page;
  run: Run;
  policy: PolicyDocument;
  planner: Planner;
  verifier: Verifier;
  store: RunStore;
  events: RunEventEmitter;
  blobs: BlobStore;
  approvals: ApprovalGate;
  logger: Logger;
  limits: {
    maxSteps: number;
    settleMs: number;
    divergenceLimit: number;
    violationLimit: number;
  };
}

export interface RunLoopResult {
  status: 'completed' | 'failed' | 'aborted' | 'rejected';
  steps: number;
  divergences: number;
  summary: string;
}

/**
 * The core loop, in the order the spec lays it out:
 *
 *   observe -> plan -> classify -> (approve) -> execute -> observe -> verify
 *
 * Two orderings in here are load-bearing and easy to get subtly wrong:
 *
 * 1. **Hard constraints are checked before the approval gate.** An action the
 *    system will not perform is never dressed up as a question. There is no
 *    "Approve" button on typing a password, because approving it would not make
 *    it happen.
 *
 * 2. **The claim is recorded before the action runs.** The step row exists, with
 *    its claim, before Playwright touches the page. A crash mid-action leaves an
 *    unverified step in the timeline rather than no evidence at all -- which is
 *    the whole point of an audit trail.
 */
export async function runLoop(deps: RunLoopDeps): Promise<RunLoopResult> {
  const { run, logger, limits } = deps;

  const executor = new Executor(deps.page, {
    providedData: run.providedData,
    allowedOrigins: run.allowedOrigins,
    settleMs: limits.settleMs,
    logger,
  });

  const history: PlannerHistoryEntry[] = [];
  let consecutiveDivergences = 0;
  let totalDivergences = 0;
  let violations = 0;
  let stepIndex = 0;
  let lastRefusal: string | null = null;
  let amendment: string | null = null;

  await deps.events.emit('run.started', {
    autonomy: run.autonomy,
    targetUrl: run.targetUrl,
  });

  /*
   * `load`, not `domcontentloaded`: accessible names are computed from
   * `innerText`, which is layout-dependent. Observe a page before its
   * stylesheets apply and two block-level spans read as one run-together
   * string -- "London52 cinemas" instead of "London 52 cinemas" -- which is
   * enough to make the first action of a run pick the wrong link.
   */
  await deps.page.goto(run.targetUrl, { waitUntil: 'load', timeout: 30_000 });

  while (stepIndex < limits.maxSteps) {
    const observation = await observe(deps.page);

    // ---- Plan -----------------------------------------------------------
    const planned = await tracer.startActiveSpan('planner.plan', async (span) => {
      try {
        return await deps.planner.plan(
          {
            task: run.task,
            // Key names only. The planner never receives a single value.
            providedDataKeys: Object.keys(run.providedData),
            url: observation.url,
            elements: renderElements(observation.elements),
            pageText: observation.text,
            history: history.slice(-5),
            lastRefusal,
            amendment,
          },
          observation,
        );
      } finally {
        span.end();
      }
    });

    lastRefusal = null;
    amendment = null;

    // Placeholders resolve here, at the last possible moment, so the value
    // exists only inside the executor call and never in a prompt or a log.
    const action: Action = {
      ...planned.action,
      value: resolvePlaceholders(planned.action.value, run.providedData),
    };

    const element = action.ref ? findElement(observation, action.ref) : undefined;

    // ---- Classify -------------------------------------------------------
    const matches: PolicyMatch[] = isTerminalAction(action.type)
      ? []
      : evaluatePolicy(deps.policy, { action, element, url: observation.url });

    const step = await deps.store.createStep({
      runId: run.id,
      index: stepIndex,
      action,
      claim: planned.claim,
      policyMatches: matches,
    });

    await deps.events.emit('step.started', {
      stepIndex,
      action: redactAction(action, run.providedData),
      claim: planned.claim,
      reasoning: truncate(planned.reasoning, 600),
      policyMatches: matches,
    });

    // ---- Terminal actions end the run ----------------------------------
    if (action.type === 'complete') {
      await deps.store.updateStep(step.id, { verdict: 'skipped', durationMs: 0 });
      return finish('completed', 'The planner reported the task complete.');
    }
    if (action.type === 'abort') {
      await deps.store.updateStep(step.id, { verdict: 'skipped', durationMs: 0 });
      return finish('aborted', planned.claim || 'The planner aborted the run.');
    }

    // ---- Hard constraints, BEFORE the human is asked anything -----------
    const violation = executor.precheck(action, observation);
    if (violation) {
      violations += 1;
      await deps.events.emit('policy.violation', {
        stepIndex,
        code: violation.code,
        message: violation.message,
        action: redactAction(action, run.providedData),
        abortsRun: violation.abortsRun,
      });
      await deps.store.updateStep(step.id, {
        verdict: 'skipped',
        verdictReason: violation.message,
        durationMs: 0,
      });

      if (violation.abortsRun) {
        return finish('aborted', violation.message);
      }
      if (violations >= limits.violationLimit) {
        return finish('aborted', `${violations} policy violations; stopping the run.`);
      }

      // Refused, not fatal: tell the planner why and let it correct.
      lastRefusal = violation.message;
      history.push({
        index: stepIndex,
        description: action.description,
        claim: planned.claim,
        verdict: 'skipped',
        verdictReason: violation.message,
      });
      stepIndex += 1;
      continue;
    }

    // ---- Approval gate --------------------------------------------------
    // The observation the action will actually run against. It is replaced when
    // an approval pause makes the original one old news.
    let current = observation;

    if (requiresApproval(run.autonomy, matches)) {
      const { decision, approvalId, approved } = await requestApproval({
        deps,
        step,
        stepIndex,
        action,
        matches,
      });

      if (decision === 'rejected') {
        return finish('rejected', 'A human rejected the action and stopped the run.');
      }
      if (decision.startsWith('amended:')) {
        amendment = decision.slice('amended:'.length);
        history.push({
          index: stepIndex,
          description: action.description,
          claim: planned.claim,
          verdict: 'skipped',
          verdictReason: `Amended by a human: ${amendment}`,
        });
        await deps.store.updateStep(step.id, {
          verdict: 'skipped',
          verdictReason: `Amended by a human: ${amendment}`,
          durationMs: 0,
        });
        stepIndex += 1;
        continue;
      }

      /*
       * Approved -- but a human may have been looking at that screenshot for
       * twenty minutes. Observe again and check that the thing they approved is
       * still the thing that would be clicked.
       *
       * This is not paranoia about slow reviewers. Element references are
       * positional within one observation, so a page that re-rendered while the
       * gate was open can leave the approved reference pointing at a different
       * control entirely. An approval is consent to an action on a state, not a
       * blank "yes".
       */
      if (approved) {
        current = await observe(deps.page);
        const drift = fingerprintDrift(approved, fingerprintTarget(current, action.ref));
        if (drift) {
          const message = `The page changed after this was approved: ${drift}. The action was not performed.`;
          await deps.events.emit('approval.invalidated', {
            stepIndex,
            approvalId,
            drift,
            action: redactAction(action, run.providedData),
          });
          await deps.store.updateStep(step.id, {
            verdict: 'skipped',
            verdictReason: message,
            durationMs: 0,
          });
          history.push({
            index: stepIndex,
            description: action.description,
            claim: planned.claim,
            verdict: 'skipped',
            verdictReason: message,
          });
          // Re-plan against what is on screen now. The human is asked again if
          // the fresh action still matches a guarded rule.
          lastRefusal = message;
          stepIndex += 1;
          continue;
        }
      }
    }

    // ---- Execute --------------------------------------------------------
    const outcome = await executor.execute(action, current);

    if (outcome.status === 'refused') {
      violations += 1;
      await deps.events.emit('policy.violation', {
        stepIndex,
        code: outcome.violation.code,
        message: outcome.violation.message,
        action: redactAction(action, run.providedData),
        abortsRun: outcome.violation.abortsRun,
      });
      await deps.store.updateStep(step.id, {
        verdict: 'skipped',
        verdictReason: outcome.violation.message,
        durationMs: outcome.durationMs,
      });
      if (outcome.violation.abortsRun || violations >= limits.violationLimit) {
        return finish('aborted', outcome.violation.message);
      }
      lastRefusal = outcome.violation.message;
      stepIndex += 1;
      continue;
    }

    if (outcome.status === 'error') {
      logger.warn({ stepIndex, message: outcome.message }, 'action failed to execute');
      await deps.store.updateStep(step.id, {
        verdict: 'skipped',
        verdictReason: `Action could not be performed: ${outcome.message}`,
        durationMs: outcome.durationMs,
      });
      history.push({
        index: stepIndex,
        description: action.description,
        claim: planned.claim,
        verdict: 'skipped',
        verdictReason: `Action could not be performed: ${outcome.message}`,
      });
      lastRefusal = `The previous action could not be performed: ${outcome.message}`;
      stepIndex += 1;
      continue;
    }

    // ---- Observe the result --------------------------------------------
    const after = await observe(deps.page);
    const shot = await captureScreenshot(deps.page);
    const key = screenshotKey(run.id, stepIndex, 'after');
    await deps.blobs.put(key, shot, 'image/png');

    await deps.store.updateStep(step.id, {
      screenshotKey: key,
      a11ySnapshot: after,
      urlAfter: after.url,
      targetBox: outcome.targetBox,
      durationMs: outcome.durationMs,
    });

    await deps.events.emit('step.executed', {
      stepIndex,
      url: after.url,
      screenshotKey: key,
      targetBox: outcome.targetBox,
      durationMs: outcome.durationMs,
    });

    // ---- Verify ---------------------------------------------------------
    const { verdict, reason } = await verifyStep({
      deps,
      claim: planned.claim,
      observation: after,
      screenshot: shot,
    });

    await deps.store.updateStep(step.id, { verdict, verdictReason: reason });
    await deps.events.emit('step.verified', {
      stepIndex,
      verdict,
      reason,
      claim: planned.claim,
    });

    history.push({
      index: stepIndex,
      description: action.description,
      claim: planned.claim,
      verdict,
      verdictReason: reason,
    });

    if (verdict === 'disagree') {
      consecutiveDivergences += 1;
      totalDivergences += 1;
      await deps.store.updateRun(run.id, { divergenceCount: totalDivergences });
      await deps.events.emit('divergence.detected', {
        stepIndex,
        claim: planned.claim,
        reason,
        consecutive: consecutiveDivergences,
        limit: limits.divergenceLimit,
      });

      // Three strikes. A single divergence is usually the page lagging behind
      // the agent; three in a row means the agent's model of the screen is
      // wrong and every further action is being taken half-blind.
      if (consecutiveDivergences >= limits.divergenceLimit) {
        return finish(
          'aborted',
          `${consecutiveDivergences} consecutive divergences between the agent's claims and the screen.`,
        );
      }
    } else {
      consecutiveDivergences = 0;
    }

    stepIndex += 1;
  }

  return finish('aborted', `Reached the step limit of ${limits.maxSteps} without completing.`);

  function finish(status: RunLoopResult['status'], summary: string): RunLoopResult {
    return { status, steps: stepIndex + 1, divergences: totalDivergences, summary };
  }
}

export interface ApprovalOutcome {
  decision: 'approved' | 'rejected' | `amended:${string}`;
  approvalId: string;
  /** What the human was actually shown, for the staleness check on resume. */
  approved: TargetFingerprint | null;
}

/** Ask a human. Blocks until they answer or the gate times out. */
async function requestApproval(args: {
  deps: RunLoopDeps;
  step: Step;
  stepIndex: number;
  action: Action;
  matches: PolicyMatch[];
}): Promise<ApprovalOutcome> {
  const { deps, step, stepIndex, action, matches } = args;

  // Put the target on screen before capturing, so the human is shown the thing
  // they are being asked about rather than wherever the page happened to be.
  const box = await focusTargetForApproval(deps.page, action.ref);
  const shot = await captureScreenshot(deps.page);
  const key = screenshotKey(deps.run.id, stepIndex, 'approval');
  await deps.blobs.put(key, shot, 'image/png');

  const reason =
    matches.length > 0
      ? `${matches.map((m) => m.description).join('; ')}.`
      : 'This run is set to strict autonomy, which pauses before every action.';

  const approval = await deps.store.createApproval({
    runId: deps.run.id,
    stepId: step.id,
    ruleIds: matches.map((m) => m.ruleId),
  });

  // Fingerprinted from the page as it stands behind the screenshot the human is
  // about to be shown -- scrolling the target into view can itself change the
  // layout, so this is taken after that, not before.
  const approved = fingerprintTarget(await observe(deps.page), action.ref);

  await deps.store.updateRun(deps.run.id, { status: 'awaiting_approval' });
  await deps.events.emit('approval.requested', {
    stepIndex,
    approvalId: approval.id,
    action: redactAction(action, deps.run.providedData),
    matches,
    highestSeverity: matches.length > 0 ? highestSeverity(matches) : 'medium',
    screenshotKey: key,
    targetBox: box,
    reason,
  });

  const resolution = await deps.approvals.request({
    runId: deps.run.id,
    stepId: step.id,
    stepIndex,
    action,
    matches,
    screenshotKey: key,
    targetBox: box,
    reason,
  });

  await deps.store.updateRun(deps.run.id, { status: 'running' });
  await deps.events.emit('approval.resolved', {
    stepIndex,
    approvalId: approval.id,
    decision: resolution.decision,
    amendment: resolution.amendment,
    resolvedBy: resolution.resolvedBy,
  });

  const decision =
    resolution.decision === 'rejected'
      ? ('rejected' as const)
      : resolution.decision === 'amended'
        ? (`amended:${resolution.amendment ?? ''}` as const)
        : ('approved' as const);

  return { decision, approvalId: approval.id, approved };
}

/**
 * Run the verifier and normalise its answer.
 *
 * A verifier that throws must not silently become an AGREE. If the independent
 * check is unavailable, the step is recorded as unverified and says so.
 */
async function verifyStep(args: {
  deps: RunLoopDeps;
  claim: string;
  observation: Observation;
  screenshot: Uint8Array;
}): Promise<{ verdict: Verdict; reason: string }> {
  const { deps, claim, observation, screenshot } = args;

  return tracer.startActiveSpan('verifier.verify', async (span) => {
    try {
      const result = await deps.verifier.verify(
        {
          claim,
          url: observation.url,
          elements: renderElements(observation.elements),
          pageText: observation.text,
          screenshot: {
            base64: Buffer.from(screenshot).toString('base64'),
            mediaType: 'image/png',
          },
        },
        observation,
      );
      span.setStatus({ code: SpanStatusCode.OK });
      const verdict =
        result.verdict === 'AGREE'
          ? ('agree' as const)
          : result.verdict === 'DISAGREE'
            ? ('disagree' as const)
            : ('unverifiable' as const);
      return { verdict, reason: result.reason };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      span.setStatus({ code: SpanStatusCode.ERROR, message });
      deps.logger.error({ error: message }, 'verifier unavailable');
      return {
        verdict: 'skipped' as const,
        reason: `The claim could not be independently checked: ${message}`,
      };
    } finally {
      span.end();
    }
  });
}

/**
 * Replace any supplied value with its key name before an action goes into an
 * event or the timeline.
 *
 * The agent is allowed to type the user's email into the page. It is not
 * allowed to write it into an audit log that someone will later screenshot.
 */
export function redactAction(action: Action, providedData: Record<string, string>): Action {
  if (action.value === null) return action;
  const entry = Object.entries(providedData).find(
    ([, value]) => value.trim().toLowerCase() === action.value?.trim().toLowerCase(),
  );
  if (!entry) return action;
  return { ...action, value: `«${entry[0]}»` };
}

/** Timestamp helper kept next to the loop so step ordering is easy to audit. */
export const loopStartedAt = nowIso;
