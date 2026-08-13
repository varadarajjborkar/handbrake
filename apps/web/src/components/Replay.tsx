'use client';

import { type Run, type RunEvent } from '@handbrake/core/contract';
import { Chip, EmptyState, cn } from '@handbrake/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { getHistory, getRun, screenshotUrl } from '@/lib/api';
import {
  DECISION_LABELS,
  DECISION_TONES,
  formatDuration,
  SEVERITY_TONES,
  VERDICT_LABELS,
  VERDICT_TONES,
} from '@/lib/format';
import { project, type TimelineStep } from '@/lib/projection';

/**
 * Step-by-step review of a finished run.
 *
 * Replay reads the same event log the live view folds, so what it shows is not
 * a reconstruction -- it is the record. The verifier's reason is printed
 * verbatim under every step, including the boring ones: seeing the model's
 * actual sentence next to the screenshot it was looking at is what makes the
 * verification believable.
 */
export function Replay({ runId }: { runId: string }) {
  const [run, setRun] = useState<Run | null>(null);
  const [steps, setSteps] = useState<TimelineStep[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getRun(runId), getHistory(runId)])
      .then(([detail, history]: [{ run: Run }, RunEvent[]]) => {
        if (cancelled) return;
        setRun(detail.run);
        setSteps(project(history).steps);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [runId]);

  const total = steps?.length ?? 0;

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowLeft') {
        setCursor((value) => Math.max(0, value - 1));
      } else if (event.key === 'ArrowRight') {
        setCursor((value) => Math.min(total - 1, value + 1));
      } else if (event.key === 'Home') {
        setCursor(0);
      } else if (event.key === 'End') {
        setCursor(Math.max(0, total - 1));
      } else {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [total]);

  if (error) {
    return <EmptyState title="That run could not be loaded" body={error} />;
  }

  if (!steps) {
    return <p className="text-fg-muted py-16 text-center text-sm">Loading the run…</p>;
  }

  if (steps.length === 0) {
    return (
      <EmptyState
        title="Nothing to replay yet"
        body="This run has not executed a step. Once it does, every screenshot, claim and verdict is replayable here."
        action={
          <Link href={`/runs/${runId}`} className="text-fg-muted hover:text-fg text-sm">
            Back to the run
          </Link>
        }
      />
    );
  }

  const step = steps[Math.min(cursor, steps.length - 1)]!;

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center gap-3">
        <Link
          href={`/runs/${runId}`}
          className="text-fg-faint hover:text-fg-muted text-xs transition-colors duration-150"
        >
          ← Run
        </Link>
        <h1 className="text-fg max-w-2xl truncate text-sm">{run?.task ?? 'Replay'}</h1>
        <span className="text-fg-faint ml-auto font-mono text-[11px]">
          step {String(step.index).padStart(2, '0')} / {String(steps.length - 1).padStart(2, '0')}
        </span>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        {/*
          Height-driven rather than width-driven: the screenshots are square, so
          sizing from the viewport height is what keeps the scrubber -- the
          control this screen exists for -- above the fold.
        */}
        <div className="border-line bg-surface relative mx-auto aspect-square h-[60vh] max-h-[680px] w-auto max-w-full overflow-hidden rounded-[var(--radius-card)] border">
          {steps.map((candidate, position) => {
            // Only the neighbours are mounted: a crossfade needs the outgoing
            // frame, and nothing needs the other twelve screenshots in memory.
            if (Math.abs(position - cursor) > 1 || !candidate.screenshotKey) return null;
            return (
              <img
                key={candidate.index}
                src={screenshotUrl(candidate.screenshotKey)}
                alt={
                  position === cursor
                    ? `Screenshot after step ${candidate.index}: ${candidate.action.description}`
                    : ''
                }
                aria-hidden={position === cursor ? undefined : true}
                className={cn(
                  'absolute inset-0 h-full w-full object-contain transition-opacity duration-150 ease-[var(--ease-out)]',
                  position === cursor ? 'opacity-100' : 'opacity-0',
                )}
              />
            );
          })}
          {!step.screenshotKey ? (
            <p className="text-fg-faint absolute inset-0 flex items-center justify-center px-8 text-center text-xs">
              No screenshot was captured for this step.
            </p>
          ) : null}
        </div>

        <aside className="flex flex-col gap-4">
          <div>
            <p className="text-fg-muted text-[11px] font-medium">Action</p>
            <p className="border-line bg-surface text-fg mt-1 rounded-[var(--radius-control)] border px-3 py-2 font-mono text-[13px] leading-relaxed">
              {step.action.description}
            </p>
          </div>

          <div>
            <p className="text-fg-muted text-[11px] font-medium">Agent claimed</p>
            <p className="text-fg mt-1 text-[13px] leading-relaxed">{step.claim || '—'}</p>
          </div>

          <div>
            <div className="flex items-center gap-2">
              <p className="text-fg-muted text-[11px] font-medium">Verifier said</p>
              {step.verdict ? (
                <Chip tone={VERDICT_TONES[step.verdict]}>{VERDICT_LABELS[step.verdict]}</Chip>
              ) : (
                <Chip>not verified</Chip>
              )}
            </div>
            <p
              className={cn(
                'mt-1 text-[13px] leading-relaxed',
                step.verdict === 'disagree'
                  ? 'text-disagree'
                  : step.verdict === 'unverifiable'
                    ? 'text-awaiting'
                    : 'text-fg-muted',
              )}
            >
              {step.verdictReason ?? '—'}
            </p>
          </div>

          {step.approval ? (
            <div>
              <p className="text-fg-muted text-[11px] font-medium">Approval</p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <Chip tone={SEVERITY_TONES[step.approval.highestSeverity]}>
                  {step.approval.highestSeverity}
                </Chip>
                {step.approval.decision ? (
                  <Chip tone={DECISION_TONES[step.approval.decision]}>
                    {DECISION_LABELS[step.approval.decision]}
                  </Chip>
                ) : (
                  <Chip tone="awaiting">unresolved</Chip>
                )}
                {step.approval.resolvedBy ? (
                  <span className="text-fg-faint font-mono text-[11px]">
                    by {step.approval.resolvedBy}
                  </span>
                ) : null}
              </div>
              {step.approval.amendment ? (
                <p className="text-fg-muted mt-1.5 text-[13px] leading-relaxed">
                  “{step.approval.amendment}”
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="border-line text-fg-faint flex flex-wrap gap-x-6 gap-y-1 border-t pt-3 font-mono text-[11px]">
            <span>{formatDuration(step.durationMs)}</span>
            {step.url ? <span className="break-all">{step.url}</span> : null}
          </div>
        </aside>
      </div>

      <Scrubber steps={steps} cursor={cursor} onSelect={setCursor} />
    </div>
  );
}

function Scrubber({
  steps,
  cursor,
  onSelect,
}: {
  steps: TimelineStep[];
  cursor: number;
  onSelect: (index: number) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div
        role="group"
        aria-label="Run steps"
        className="flex w-full items-end gap-1 overflow-x-auto pb-1"
      >
        {steps.map((step, position) => {
          const tone =
            step.violation !== null
              ? 'bg-violation'
              : step.verdict === 'disagree'
                ? 'bg-disagree'
                : step.verdict === 'unverifiable' || step.approval
                  ? 'bg-awaiting'
                  : // Agreement is the common case, so it stays quiet: the
                    // scrubber's job is to make the one divergent step findable.
                    step.verdict === 'agree'
                    ? 'bg-agree/35'
                    : 'bg-line';
          return (
            <button
              key={step.index}
              type="button"
              onClick={() => onSelect(position)}
              aria-current={position === cursor ? 'true' : undefined}
              aria-label={`Step ${step.index}: ${step.action.description}`}
              title={`${String(step.index).padStart(2, '0')} · ${step.action.description}`}
              className="group flex min-w-6 flex-1 flex-col items-center gap-1"
            >
              <span
                className={cn(
                  'w-full rounded-[2px] transition-all duration-150 ease-[var(--ease-out)]',
                  tone,
                  position === cursor ? 'h-6' : 'h-3 opacity-60 group-hover:opacity-100',
                )}
              />
              <span
                className={cn(
                  'font-mono text-[10px] tabular-nums',
                  position === cursor ? 'text-fg' : 'text-fg-faint',
                )}
              >
                {String(step.index).padStart(2, '0')}
              </span>
            </button>
          );
        })}
      </div>
      <p className="text-fg-faint text-[11px]">
        Use ← and → to step through the run. Home and End jump to the ends.
      </p>
    </div>
  );
}
