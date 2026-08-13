import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
type Size = 'sm' | 'md';

const VARIANTS: Record<Variant, string> = {
  // The accent is near-white, so its text is the background colour.
  primary: 'bg-accent text-bg hover:bg-white disabled:hover:bg-accent',
  secondary: 'bg-raised text-fg border border-line hover:border-fg-faint',
  // Reject is destructive, and the one place a control is allowed to be red.
  danger: 'bg-transparent text-violation border border-violation/40 hover:border-violation',
  ghost: 'bg-transparent text-fg-muted hover:text-fg',
};

const SIZES: Record<Size, string> = {
  sm: 'h-7 px-2.5 text-xs',
  md: 'h-9 px-3.5 text-sm',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  children: ReactNode;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-[var(--radius-control)]',
        'whitespace-nowrap font-medium transition-colors duration-150 ease-[var(--ease-out)]',
        'disabled:cursor-not-allowed disabled:opacity-45',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}
