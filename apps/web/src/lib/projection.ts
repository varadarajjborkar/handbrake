import {
  isEvent,
  type Action,
  type BoundingBox,
  type Decision,
  type PolicyMatch,
  type RunEvent,
  type RunStatus,
  type Severity,
  type Verdict,
} from '@handbrake/core/contract';

/**
 * Everything the UI renders is a fold over the event log.
 *
 * There is no second source of truth for the timeline: the live view folds
 * events as they stream in, and replay folds the same events read back from
 * Postgres. Both screens are therefore guaranteed to agree, and "what the UI
 * showed" is reconstructible from the database alone -- which is the point of
 * an audit trail.
 */

export interface TimelineStep {
  index: number;
  action: Action;
  /** The planner's claim, recorded before the action ran. */
  claim: string;
  reasoning: string;
  policyMatches: PolicyMatch[];
  startedAt: string;
  url: string | null;
  screenshotKey: string | null;
  targetBox: BoundingBox | null;
  durationMs: number | null;
  verdict: Verdict | null;
  /** The verifier's own words. Shown verbatim; never summarised. */
  verdictReason: string | null;
  violation: { code: string; message: string; abortsRun: boolean } | null;
  /**
   * Set when the page changed between the screenshot a human approved and the
   * moment the action would have run, so the approval was not used.
   */
  invalidated: string | null;
  approval: StepApproval | null;
}

export interface StepApproval {
  id: string;
  matches: PolicyMatch[];
  highestSeverity: Severity;
  reason: string;
  screenshotKey: string | null;
  targetBox: BoundingBox | null;
  decision: Decision | null;
  amendment: string | null;
  resolvedBy: string | null;
}

export interface RunProjection {
  steps: TimelineStep[];
  /** Set once a terminal event arrives; otherwise the run row's status stands. */
  terminalStatus: RunStatus | null;
  summary: string | null;
  error: string | null;
  divergences: number;
  durationMs: number | null;
  /** The approval currently blocking the run, if any. */
  pending: { stepIndex: number; approval: StepApproval } | null;
}

export function project(events: RunEvent[]): RunProjection {
  const byIndex = new Map<number, TimelineStep>();
  let terminalStatus: RunStatus | null = null;
  let summary: string | null = null;
  let error: string | null = null;
  let durationMs: number | null = null;
  let pending: RunProjection['pending'] = null;

  const stepAt = (index: number): TimelineStep => {
    const existing = byIndex.get(index);
    if (existing) return existing;
    const blank: TimelineStep = {
      index,
      action: { type: 'click', ref: null, value: null, description: 'Unknown action' },
      claim: '',
      reasoning: '',
      policyMatches: [],
      startedAt: '',
      url: null,
      screenshotKey: null,
      targetBox: null,
      durationMs: null,
      verdict: null,
      verdictReason: null,
      violation: null,
      invalidated: null,
      approval: null,
    };
    byIndex.set(index, blank);
    return blank;
  };

  for (const event of events) {
    if (isEvent(event, 'step.started')) {
      const step = stepAt(event.payload.stepIndex);
      step.action = event.payload.action;
      step.claim = event.payload.claim;
      step.reasoning = event.payload.reasoning;
      step.policyMatches = event.payload.policyMatches;
      step.startedAt = event.createdAt;
    } else if (isEvent(event, 'step.executed')) {
      const step = stepAt(event.payload.stepIndex);
      step.url = event.payload.url;
      step.screenshotKey = event.payload.screenshotKey;
      step.targetBox = event.payload.targetBox;
      step.durationMs = event.payload.durationMs;
    } else if (isEvent(event, 'step.verified')) {
      const step = stepAt(event.payload.stepIndex);
      step.verdict = event.payload.verdict;
      step.verdictReason = event.payload.reason;
    } else if (isEvent(event, 'policy.violation')) {
      const step = stepAt(event.payload.stepIndex);
      step.violation = {
        code: event.payload.code,
        message: event.payload.message,
        abortsRun: event.payload.abortsRun,
      };
      step.action = event.payload.action;
    } else if (isEvent(event, 'approval.requested')) {
      const step = stepAt(event.payload.stepIndex);
      step.action = event.payload.action;
      step.approval = {
        id: event.payload.approvalId,
        matches: event.payload.matches,
        highestSeverity: event.payload.highestSeverity,
        reason: event.payload.reason,
        screenshotKey: event.payload.screenshotKey,
        targetBox: event.payload.targetBox,
        decision: null,
        amendment: null,
        resolvedBy: null,
      };
      pending = { stepIndex: step.index, approval: step.approval };
    } else if (isEvent(event, 'approval.invalidated')) {
      const step = stepAt(event.payload.stepIndex);
      step.invalidated = event.payload.drift;
      if (pending?.approval.id === event.payload.approvalId) pending = null;
    } else if (isEvent(event, 'approval.resolved')) {
      const step = stepAt(event.payload.stepIndex);
      if (step.approval && step.approval.id === event.payload.approvalId) {
        step.approval.decision = event.payload.decision;
        step.approval.amendment = event.payload.amendment;
        step.approval.resolvedBy = event.payload.resolvedBy;
      }
      if (pending?.approval.id === event.payload.approvalId) pending = null;
    } else if (isEvent(event, 'run.completed')) {
      terminalStatus = 'completed';
      summary = event.payload.summary;
      durationMs = event.payload.durationMs;
    } else if (isEvent(event, 'run.aborted')) {
      terminalStatus = event.payload.status;
      summary = event.payload.reason;
    } else if (isEvent(event, 'run.failed')) {
      terminalStatus = event.payload.status;
      error = event.payload.error;
    }
  }

  const steps = [...byIndex.values()].sort((a, b) => a.index - b.index);
  return {
    steps,
    terminalStatus,
    summary,
    error,
    divergences: steps.filter((step) => step.verdict === 'disagree').length,
    durationMs,
    pending,
  };
}
