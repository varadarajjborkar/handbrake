import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cn } from './cn';

const CONTROL = cn(
  'w-full rounded-[var(--radius-control)] border border-line bg-bg px-3 py-2',
  'text-sm text-fg placeholder:text-fg-faint',
  'transition-colors duration-150 ease-[var(--ease-out)] hover:border-fg-faint/60',
  'focus:border-fg-faint focus:outline-none',
  'disabled:cursor-not-allowed disabled:opacity-45',
);

export function Label({
  htmlFor,
  children,
  hint,
}: {
  htmlFor: string;
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div className="mb-1.5 flex items-baseline justify-between gap-3">
      <label htmlFor={htmlFor} className="text-fg-muted text-xs font-medium">
        {children}
      </label>
      {hint ? <span className="text-fg-faint text-[11px]">{hint}</span> : null}
    </div>
  );
}

// `ComponentPropsWithRef` rather than the HTML attribute types: React 19 passes
// `ref` as an ordinary prop, and callers do need to focus these.
export function Input({ className, ...props }: ComponentPropsWithRef<'input'>) {
  return <input className={cn(CONTROL, className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentPropsWithRef<'textarea'>) {
  return <textarea className={cn(CONTROL, 'resize-y', className)} {...props} />;
}

export function Select({ className, children, ...props }: ComponentPropsWithRef<'select'>) {
  return (
    <select className={cn(CONTROL, 'appearance-none pr-8', className)} {...props}>
      {children}
    </select>
  );
}
