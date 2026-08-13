'use client';

import { Chip, cn } from '@handbrake/ui';
import { formatDuration, VERDICT_LABELS, VERDICT_TONES } from '@/lib/format';
import type { TimelineStep } from '@/lib/projection';

/**
 * One row per step: index, what the agent did, what the verifier made of it.
 *
 * Divergent steps get a left border and nothing else. The temptation is to make
 * a caught divergence shout, but a timeline that shouts four times stops being
 * readable -- and the verdict chip already says DISAGREE in the one colour that
 * means it.
 */
export function Timeline({
  steps,
  selectedIndex,
  onSelect,
  renderAfter,
}: {
  steps: TimelineStep[];
  selectedIndex: number | null;
  onSelect: (index: number) => void;
  /** Slot for the approval card, which appears inline at its own step. */
  renderAfter?: (step: TimelineStep) => React.ReactNode;
}) {
  return (
    <ol aria-live="polite" aria-relevant="additions" className="flex flex-col gap-2">
      {steps.map((step) => (
        <li key={step.index} className="flex flex-col gap-2">
          <TimelineRow
            step={step}
            selected={selectedIndex === step.index}
            onSelect={() => onSelect(step.index)}
          />
          {renderAfter?.(step)}
        </li>
      ))}
    </ol>
  );
}

function TimelineRow({
  step,
  selected,
  onSelect,
}: {
  step: TimelineStep;
  selected: boolean;
  onSelect: () => void;
}) {
  const diverged = step.verdict === 'disagree';
  const violated = step.violation !== null;
  const unverifiable = step.verdict === 'unverifiable';
  const invalidated = step.invalidated !== null;

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'hb-enter bg-surface w-full rounded-[var(--radius-card)] border px-3.5 py-3 text-left',
        'transition-colors duration-150 ease-[var(--ease-out)]',
        selected ? 'border-fg-faint' : 'border-line hover:border-fg-faint/50',
        // 2px of colour on the edge is enough to find it while scrolling.
        diverged && 'border-l-disagree border-l-2',
        violated && 'border-l-violation border-l-2',
        // An unchecked claim and a withdrawn approval are both open questions
        // rather than caught contradictions, so they share the awaiting edge.
        (unverifiable || invalidated) && 'border-l-awaiting border-l-2',
      )}
    >
      <div className="flex items-baseline gap-3">
        <span className="text-fg-faint font-mono text-[11px] tabular-nums">
          {String(step.index).padStart(2, '0')}
        </span>
        <span className="text-fg min-w-0 flex-1 text-[13px] leading-relaxed">
          {step.action.description}
        </span>
        <span className="text-fg-faint font-mono text-[11px] tabular-nums">
          {formatDuration(step.durationMs)}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-[calc(0.75rem+2ch)]">
        <Chip>{step.action.type}</Chip>
        {step.verdict ? (
          <Chip tone={VERDICT_TONES[step.verdict]}>{VERDICT_LABELS[step.verdict]}</Chip>
        ) : null}
        {step.approval?.decision ? <Chip tone="neutral">{step.approval.decision}</Chip> : null}
        {step.policyMatches.map((match) => (
          <Chip key={match.ruleId} tone="neutral" title={match.description}>
            {match.ruleId}
          </Chip>
        ))}
        {violated ? <Chip tone="violation">{step.violation?.code}</Chip> : null}
        {invalidated ? <Chip tone="awaiting">approval expired</Chip> : null}
      </div>

      {/*
        The verifier's reason is shown verbatim on divergence. Paraphrasing it
        would be exactly the kind of second-hand narration this tool exists to
        catch.
      */}
      {unverifiable && step.verdictReason ? (
        <p className="border-awaiting/40 text-awaiting ml-[calc(0.75rem+2ch)] mt-2 border-l pl-3 text-[13px] leading-relaxed">
          {step.verdictReason}
        </p>
      ) : null}

      {invalidated ? (
        <p className="border-awaiting/40 text-awaiting ml-[calc(0.75rem+2ch)] mt-2 border-l pl-3 text-[13px] leading-relaxed">
          The page changed after this was approved: {step.invalidated}. The action was not
          performed.
        </p>
      ) : null}

      {diverged && step.verdictReason ? (
        <p className="border-disagree/40 text-disagree ml-[calc(0.75rem+2ch)] mt-2 border-l pl-3 text-[13px] leading-relaxed">
          {step.verdictReason}
        </p>
      ) : null}

      {violated ? (
        <p className="border-violation/40 text-violation ml-[calc(0.75rem+2ch)] mt-2 border-l pl-3 text-[13px] leading-relaxed">
          {step.violation?.message}
        </p>
      ) : null}

      {selected && !diverged && !violated && !unverifiable && step.claim ? (
        <p className="text-fg-muted ml-[calc(0.75rem+2ch)] mt-2 text-[13px] leading-relaxed">
          <span className="text-fg-faint">Claimed: </span>
          {step.claim}
        </p>
      ) : null}
    </button>
  );
}
