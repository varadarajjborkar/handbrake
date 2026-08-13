import type { ReactNode } from 'react';
import { cn } from './cn';

/**
 * Empty states carry real copy. "No data" tells a reviewer nothing about what
 * the screen is for; a sentence explaining what would appear here, and how to
 * make it appear, does.
 */
export function EmptyState({
  title,
  body,
  action,
  className,
}: {
  title: string;
  body: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-3 px-6 py-14 text-center',
        className,
      )}
    >
      <p className="text-fg text-sm font-medium">{title}</p>
      <p className="text-fg-muted max-w-md text-sm leading-relaxed">{body}</p>
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
