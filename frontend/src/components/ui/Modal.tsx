'use client';

import { useEffect } from 'react';

export function Modal({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleEscape);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', handleEscape);
      document.body.style.overflow = '';
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/70 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden
      />
      {/* Panel: altura acotada al viewport + scroll interno */}
      <div
        className="relative flex max-h-[min(90vh,720px)] w-full max-w-md flex-col border border-[var(--card-border-strong)] bg-[var(--surface-raised)]"
        style={{ borderRadius: 'var(--radius)' }}
      >
        {/* Línea de acento superior */}
        <div
          className="absolute inset-x-0 top-0 z-10 h-0.5 bg-[var(--destructive)]"
          style={{ borderRadius: 'var(--radius) var(--radius) 0 0' }}
        />

        <h2
          id="modal-title"
          className="shrink-0 px-6 pt-6 font-mono text-xs font-semibold uppercase tracking-widest text-[var(--foreground)]"
        >
          {title}
        </h2>
        <div className="mt-4 min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-6">
          {children}
        </div>
      </div>
    </div>
  );
}
