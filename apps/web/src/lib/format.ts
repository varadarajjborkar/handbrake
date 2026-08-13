import type { Decision, RunStatus, Severity, Verdict } from '@handbrake/core/contract';
import type { Tone } from '@handbrake/ui';

export function formatDuration(ms: number | null): string {
  if (ms === null) return '—';
  if (ms < 1000) return `${ms}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds % 60)}s`;
}

export function formatTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatRelative(iso: string | null): string {
  if (!iso) return '—';
  const delta = Date.now() - new Date(iso).getTime();
  const minutes = Math.round(delta / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  awaiting_approval: 'Awaiting approval',
  completed: 'Completed',
  failed: 'Failed',
  aborted: 'Aborted',
  rejected: 'Rejected',
};

/**
 * Status colour is never decorative. `completed` is deliberately neutral rather
 * than green: a run that finished is not thereby a run that was correct, and
 * the only green in this product means the verifier agreed.
 */
export const RUN_STATUS_TONES: Record<RunStatus, Tone> = {
  queued: 'neutral',
  running: 'neutral',
  awaiting_approval: 'awaiting',
  completed: 'neutral',
  failed: 'violation',
  aborted: 'disagree',
  rejected: 'violation',
};

export const VERDICT_LABELS: Record<Verdict, string> = {
  agree: 'AGREE',
  disagree: 'DISAGREE',
  // The screen did not settle the claim. Distinct from `skipped`, which means
  // no check happened at all.
  unverifiable: 'UNVERIFIABLE',
  skipped: 'NOT CHECKED',
};

export const VERDICT_TONES: Record<Verdict, Tone> = {
  agree: 'agree',
  disagree: 'disagree',
  // Deliberately the awaiting colour rather than the disagree one: an
  // unverifiable claim is an open question, not a caught contradiction.
  unverifiable: 'awaiting',
  skipped: 'neutral',
};

export const SEVERITY_TONES: Record<Severity, Tone> = {
  low: 'neutral',
  medium: 'awaiting',
  high: 'disagree',
  critical: 'violation',
};

export const DECISION_LABELS: Record<Decision, string> = {
  approved: 'Approved',
  rejected: 'Rejected',
  amended: 'Amended',
};

export const DECISION_TONES: Record<Decision, Tone> = {
  approved: 'agree',
  rejected: 'violation',
  amended: 'awaiting',
};

/** `type` actions carry the literal text; the timeline shows the description. */
export function actionLabel(type: string): string {
  return type.toUpperCase();
}
