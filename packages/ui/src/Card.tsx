import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  /** Raised cards sit on top of a surface; used for the approval card. */
  raised?: boolean;
}

export function Card({ children, raised = false, className, ...props }: CardProps) {
  return (
    <div
      className={cn(
        'border-line rounded-[var(--radius-card)] border',
        raised ? 'bg-raised' : 'bg-surface',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export function CardHeader({ children, className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('border-line border-b px-4 py-3', className)} {...props}>
      {children}
    </div>
  );
}

export function CardTitle({ children, className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2 className={cn('text-fg text-sm font-medium', className)} {...props}>
      {children}
    </h2>
  );
}

export function CardBody({ children, className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('px-4 py-3', className)} {...props}>
      {children}
    </div>
  );
}
