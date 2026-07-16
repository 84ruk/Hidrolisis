'use client';

import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { Spinner } from './Spinner';

type Variant = 'primary' | 'secondary' | 'outline' | 'destructive' | 'ghost';

const variantClasses: Record<Variant, string> = {
  primary:
    'bg-[var(--primary)] text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] border border-transparent',
  secondary:
    'border border-[var(--card-border-strong)] bg-white text-[var(--foreground)] hover:border-[var(--foreground-muted)] hover:bg-[var(--muted)]',
  outline:
    'border border-[var(--card-border-strong)] bg-transparent text-[var(--foreground-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]',
  destructive:
    'bg-[var(--destructive)] text-white hover:bg-[var(--destructive-hover)] border border-transparent',
  ghost:
    'text-[var(--foreground-secondary)] shadow-none hover:bg-[var(--surface-raised)] hover:text-[var(--foreground)]',
};

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: 'sm' | 'md' | 'lg';
  isLoading?: boolean;
};

const sizeClasses = {
  sm: 'px-3 py-1.5 text-xs',
  md: 'px-4 py-2 text-sm',
  lg: 'px-6 py-2.5 text-sm',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className = '',
      variant = 'primary',
      size = 'md',
      isLoading = false,
      disabled,
      type = 'button',
      children,
      ...props
    },
    ref,
  ) => {
    const base =
      'inline-flex items-center justify-center gap-2 font-medium transition-colors shadow-sm disabled:opacity-50 disabled:pointer-events-none cursor-pointer';
    const variantClass = variantClasses[variant];
    const sizeClass = sizeClasses[size];

    return (
      <button
        ref={ref}
        type={type}
        className={`${base} ${variantClass} ${sizeClass} ${className}`}
        style={{ borderRadius: 'var(--radius)' }}
        disabled={disabled || isLoading}
        aria-busy={isLoading}
        {...props}
      >
        {isLoading ? (
          <>
            <Spinner className="size-3.5 shrink-0" />
            <span>{children}</span>
          </>
        ) : (
          children
        )}
      </button>
    );
  },
);

Button.displayName = 'Button';
