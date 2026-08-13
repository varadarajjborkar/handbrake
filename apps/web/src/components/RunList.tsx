'use client';

import { runStatusSchema, type RunSummary } from '@handbrake/core/contract';
import { Chip, Dot, EmptyState, cn } from '@handbrake/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { listRuns } from '@/lib/api';
import { formatDuration, formatRelative, RUN_STATUS_LABELS, RUN_STATUS_TONES } from '@/lib/format';

const FILTERS = ['all', ...runStatusSchema.options] as const;

export function RunList() {
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRuns(null);
    listRuns(filter)
      .then((result) => {
        if (!cancelled) setRuns(result);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [filter]);

  if (error) {
    return (
      <EmptyState
        title="The API is not reachable"
        body={
          <>
            {error}. Start the stack with{' '}
            <code className="text-fg-muted font-mono">docker compose up</code>, or point{' '}
            <code className="text-fg-muted font-mono">NEXT_PUBLIC_API_URL</code> at a running API.
          </>
        }
        className="border-line rounded-[var(--radius-card)] border border-dashed"
      />
    );
  }

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1">
        {FILTERS.map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => setFilter(option)}
            aria-pressed={filter === option}
            className={cn(
              'rounded-[var(--radius-control)] px-2 py-1 font-mono text-[11px] transition-colors duration-150',
              filter === option
                ? 'bg-raised text-fg'
                : 'text-fg-faint hover:bg-surface hover:text-fg-muted',
            )}
          >
            {option === 'all' ? 'all' : option}
          </button>
        ))}
      </div>

      {runs === null ? (
        <p className="text-fg-muted py-10 text-center text-sm">Loading runs…</p>
      ) : runs.length === 0 ? (
        <EmptyState
          title={filter === 'all' ? 'No runs yet' : `No ${filter} runs`}
          body={
            filter === 'all'
              ? 'Start one on the right. Handbrake will drive the fixture, verify every step against a screenshot, and stop for you before anything irreversible.'
              : 'Nothing matches this filter. Clear it to see the whole history.'
          }
          className="border-line rounded-[var(--radius-card)] border border-dashed"
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {runs.map((run) => (
            <li key={run.id}>
              <Link
                href={`/runs/${run.id}`}
                className="border-line bg-surface hover:border-fg-faint/50 block rounded-[var(--radius-card)] border px-4 py-3 transition-colors duration-150 ease-[var(--ease-out)]"
              >
                <div className="flex items-start gap-3">
                  <p className="text-fg min-w-0 flex-1 truncate text-[13px]">{run.task}</p>
                  <Chip tone={RUN_STATUS_TONES[run.status]}>
                    <Dot
                      tone={RUN_STATUS_TONES[run.status]}
                      pulse={run.status === 'running' || run.status === 'awaiting_approval'}
                    />
                    {RUN_STATUS_LABELS[run.status]}
                  </Chip>
                </div>

                <div className="text-fg-faint mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 font-mono text-[11px] tabular-nums">
                  <span title="Steps executed">
                    {run.stepCount} {run.stepCount === 1 ? 'step' : 'steps'}
                  </span>
                  <span
                    title="Steps where the verifier disagreed with the agent's claim"
                    className={run.divergenceCount > 0 ? 'text-disagree' : undefined}
                  >
                    {run.divergenceCount} {run.divergenceCount === 1 ? 'divergence' : 'divergences'}
                  </span>
                  <span>{formatDuration(run.durationMs)}</span>
                  <span>autonomy: {run.autonomy}</span>
                  <span className="ml-auto">{formatRelative(run.createdAt)}</span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
