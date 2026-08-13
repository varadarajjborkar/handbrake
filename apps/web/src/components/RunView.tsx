'use client';

import { AUTONOMY_DESCRIPTIONS } from '@handbrake/core/contract';
import { Chip, Dot, EmptyState, cn } from '@handbrake/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  formatDuration,
  RUN_STATUS_LABELS,
  RUN_STATUS_TONES,
  VERDICT_LABELS,
  VERDICT_TONES,
} from '@/lib/format';
import { useRunStream } from '@/lib/useRunStream';
import { ApprovalCard } from './ApprovalCard';
import { Timeline } from './Timeline';
import { Viewport } from './Viewport';

export function RunView({ runId }: { runId: string }) {
  const { run, projection, state, loadError, refreshRun } = useRunStream(runId);
  const [pinned, setPinned] = useState<number | null>(null);

  const steps = projection.steps;
  /*
   * Follow the most recent step that actually has a screenshot. The last step
   * of a finished run is `complete` or `abort`, which never touched the page --
   * defaulting to it would end every run on an empty viewport.
   */
  const latest =
    [...steps].reverse().find((step) => step.screenshotKey ?? step.approval?.screenshotKey)
      ?.index ?? (steps.length > 0 ? steps[steps.length - 1]!.index : null);
  const shownIndex = pinned ?? latest;
  const shown = steps.find((step) => step.index === shownIndex) ?? null;

  const status = projection.terminalStatus ?? run?.status ?? 'queued';
  const awaiting = projection.pending !== null;

  /*
   * The tab title carries the pause. A run that stops for a human is useless if
   * the human has switched to another tab and nothing tells them.
   */
  useEffect(() => {
    document.title = awaiting ? 'Approval required · Handbrake' : 'Run · Handbrake';
    return () => {
      document.title = 'Handbrake';
    };
  }, [awaiting]);

  if (loadError) {
    return (
      <EmptyState
        title="That run could not be loaded"
        body={
          <>
            {loadError}. If the API is not running, start it with{' '}
            <code className="text-fg-muted font-mono">docker compose up</code>.
          </>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/"
            className="text-fg-faint hover:text-fg-muted text-xs transition-colors duration-150"
          >
            ← Runs
          </Link>
          <Chip tone={awaiting ? 'awaiting' : RUN_STATUS_TONES[status]}>
            <Dot
              tone={awaiting ? 'awaiting' : RUN_STATUS_TONES[status]}
              pulse={status === 'running' || awaiting}
            />
            {awaiting ? 'Awaiting approval' : RUN_STATUS_LABELS[status]}
          </Chip>
          {run ? (
            <Chip title={AUTONOMY_DESCRIPTIONS[run.autonomy]}>autonomy: {run.autonomy}</Chip>
          ) : null}
          <span className="text-fg-faint font-mono text-[11px]">{runId.slice(0, 8)}</span>
          <div className="ml-auto flex items-center gap-3">
            <StreamBadge state={state} />
            <Link
              href={`/runs/${runId}/replay`}
              className="border-line text-fg-muted hover:border-fg-faint hover:text-fg rounded-[var(--radius-control)] border px-2.5 py-1 text-xs transition-colors duration-150"
            >
              Replay
            </Link>
          </div>
        </div>

        <div>
          <h1 className="text-fg max-w-3xl text-lg font-medium leading-snug">
            {run?.task ?? 'Loading…'}
          </h1>
          {run ? (
            <p className="text-fg-faint mt-1.5 font-mono text-xs">
              {run.targetUrl}
              {Object.keys(run.providedData).length > 0 ? (
                <>
                  {' · '}
                  {/* Keys only. The values are the one thing this UI must never show. */}
                  <span title="The only values this run is permitted to type">
                    provided: {Object.keys(run.providedData).join(', ')}
                  </span>
                </>
              ) : null}
            </p>
          ) : null}
        </div>

        <dl className="border-line flex flex-wrap gap-x-8 gap-y-2 border-y py-3">
          <Stat label="Steps" value={String(steps.length)} />
          <Stat
            label="Divergences"
            value={String(projection.divergences)}
            tone={projection.divergences > 0 ? 'text-disagree' : undefined}
          />
          <Stat
            label="Duration"
            value={formatDuration(
              projection.durationMs ??
                (run?.startedAt && run.endedAt
                  ? new Date(run.endedAt).getTime() - new Date(run.startedAt).getTime()
                  : null),
            )}
          />
        </dl>

        {projection.summary || projection.error ? (
          <p
            className={cn(
              'text-[13px] leading-relaxed',
              projection.error ? 'text-violation' : 'text-fg-muted',
            )}
          >
            {projection.error ?? projection.summary}
          </p>
        ) : null}
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className="min-w-0">
          {steps.length === 0 ? (
            <EmptyState
              title="Waiting for the first step"
              body="The run is queued. As soon as the worker picks it up, each planned action, its screenshot and the verifier's verdict will stream in here."
              className="border-line rounded-[var(--radius-card)] border border-dashed"
            />
          ) : (
            <Timeline
              steps={steps}
              selectedIndex={shownIndex}
              onSelect={(index) => setPinned(index === pinned ? null : index)}
              renderAfter={(step) =>
                projection.pending && projection.pending.stepIndex === step.index ? (
                  <ApprovalCard
                    approval={projection.pending.approval}
                    stepIndex={step.index}
                    action={step.action}
                    onResolved={refreshRun}
                  />
                ) : null
              }
            />
          )}
        </div>

        <aside className="lg:sticky lg:top-20 lg:self-start">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-fg-muted text-xs font-medium">
              {shown ? `Step ${String(shown.index).padStart(2, '0')}` : 'Viewport'}
            </p>
            {pinned !== null ? (
              <button
                type="button"
                onClick={() => setPinned(null)}
                className="text-fg-faint hover:text-fg-muted text-[11px] transition-colors duration-150"
              >
                Follow latest
              </button>
            ) : null}
          </div>

          {/*
            A step that is paused for approval has not executed, so it has no
            "after" screenshot yet. The approval's own capture is the right
            thing to show: it is the page as it stands, waiting.
          */}
          <Viewport
            screenshotKey={shown?.screenshotKey ?? shown?.approval?.screenshotKey ?? null}
            targetBox={shown?.targetBox ?? shown?.approval?.targetBox ?? null}
            fadeKey={shown?.index}
          />

          {shown ? (
            <div className="mt-3 flex flex-col gap-3">
              {shown.url ? (
                <p className="text-fg-faint break-all font-mono text-[11px]">{shown.url}</p>
              ) : null}

              <div>
                <p className="text-fg-muted text-[11px] font-medium">Agent claimed</p>
                <p className="text-fg mt-1 text-[13px] leading-relaxed">{shown.claim || '—'}</p>
              </div>

              {shown.verdict ? (
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-fg-muted text-[11px] font-medium">Verifier</p>
                    <Chip tone={VERDICT_TONES[shown.verdict]}>{VERDICT_LABELS[shown.verdict]}</Chip>
                  </div>
                  <p className="text-fg-muted mt-1 text-[13px] leading-relaxed">
                    {shown.verdictReason ?? '—'}
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div>
      <dt className="text-fg-faint text-[11px]">{label}</dt>
      <dd className={cn('text-fg mt-0.5 font-mono text-sm tabular-nums', tone)}>{value}</dd>
    </div>
  );
}

function StreamBadge({ state }: { state: 'connecting' | 'live' | 'closed' | 'error' }) {
  const label = {
    connecting: 'connecting',
    live: 'live',
    closed: 'closed',
    error: 'stream error',
  }[state];
  return (
    <span className="text-fg-faint flex items-center gap-1.5 font-mono text-[11px]">
      <Dot tone={state === 'error' ? 'violation' : 'neutral'} pulse={state === 'live'} />
      {label}
    </span>
  );
}
