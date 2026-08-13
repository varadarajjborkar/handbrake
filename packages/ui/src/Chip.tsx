import type { ReactNode } from 'react';
import { cn } from './cn';

/**
 * The semantic vocabulary of the whole UI.
 *
 * `neutral` is the default and covers everything that is merely information.
 * The four coloured tones are reserved for verdicts and run state, which is why
 * they are named after meanings rather than colours -- there is no `green` here
 * to reach for when something needs cheering up.
 */
export type Tone = 'neutral' | 'agree' | 'disagree' | 'violation' | 'awaiting';

const TONES: Record<Tone, string> = {
  neutral: 'border-line bg-raised text-fg-muted',
  agree: 'border-agree/30 bg-agree/10 text-agree',
  disagree: 'border-disagree/35 bg-disagree/10 text-disagree',
  violation: 'border-violation/35 bg-violation/10 text-violation',
  awaiting: 'border-awaiting/35 bg-awaiting/10 text-awaiting',
};

export interface ChipProps {
  tone?: Tone;
  children: ReactNode;
  className?: string;
  title?: string;
}

export function Chip({ tone = 'neutral', children, className, title }: ChipProps) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border',
        'whitespace-nowrap px-1.5 py-0.5 font-mono text-[11px] leading-4 tracking-tight',
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** A 6px dot. `pulse` marks a run that is still moving. */
export function Dot({ tone = 'neutral', pulse = false }: { tone?: Tone; pulse?: boolean }) {
  const fill: Record<Tone, string> = {
    neutral: 'bg-fg-faint',
    agree: 'bg-agree',
    disagree: 'bg-disagree',
    violation: 'bg-violation',
    awaiting: 'bg-awaiting',
  };
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-block size-1.5 shrink-0 rounded-full',
        fill[tone],
        pulse && 'animate-pulse',
      )}
    />
  );
}
