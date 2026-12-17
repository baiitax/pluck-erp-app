'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BsXLg } from 'react-icons/bs';

/**
 * Right-hand slide-over used for every multi-field data entry (stock purchase,
 * supplier advance, purchase order, dispatch, bank, product, bank instruction,
 * payable). Sections keep long forms readable; the footer stays put so Submit
 * is always reachable on a phone.
 *
 * Accessibility: `role="dialog"` + `aria-modal`, focus moves to the panel on
 * open and returns to the trigger on close, `Esc` closes, and Tab is trapped
 * inside the panel while it is open. Nothing animates for longer than 150ms so
 * daily entry never feels sluggish.
 */
export default function SlideOverDrawer({
  open, onClose, title, subtitle, reference, children, footer, width = 'xl',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  /** Reference code preview, e.g. the STCK-* number that will be issued. */
  reference?: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: 'xl' | '2xl';
}) {
  const panel = useRef<HTMLDivElement>(null);
  const restoreTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    restoreTo.current = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !panel.current) return;
      const focusable = panel.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.body.style.overflow = previousOverflow;
      restoreTo.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[120] print:hidden" role="presentation">
      <button
        type="button"
        aria-label="Close panel"
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default bg-slate-950/30 backdrop-blur-[2px]"
        tabIndex={-1}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={[
          'absolute right-0 top-0 flex h-full w-full flex-col bg-white shadow-2xl outline-none',
          'animate-[drawer-in_180ms_ease-out_both]',
          width === '2xl' ? 'max-w-2xl' : 'max-w-xl',
        ].join(' ')}
        style={{ animationName: 'drawer-in' }}
      >
        <style>{`@keyframes drawer-in{from{transform:translateX(16px);opacity:.6}to{transform:translateX(0);opacity:1}}`}</style>

        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">{title}</h2>
              {reference && <span className="code-chip">{reference}</span>}
            </div>
            {subtitle && <p className="mt-1 text-[11.5px] leading-4 text-slate-500">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close (Esc)"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
          >
            <BsXLg size={14} />
          </button>
        </header>

        <div className="cfo-scrollbar flex-1 overflow-y-auto px-5 py-5">{children}</div>

        {footer && <div className="border-t border-slate-200 bg-slate-50/70 px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** Sectioned block inside a drawer: numbered heading + fields. */
export function DrawerSection({
  step, title, description, children,
}: {
  step?: number; title: string; description?: string; children: ReactNode;
}) {
  return (
    <section className="mb-6 last:mb-0">
      <div className="mb-3 flex items-center gap-2">
        {step !== undefined && (
          <span className="num grid h-5 w-5 place-items-center rounded-md bg-slate-900 text-[10px] font-semibold text-white">{step}</span>
        )}
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500">{title}</h3>
      </div>
      {description && <p className="mb-3 text-[11.5px] leading-4 text-slate-500">{description}</p>}
      <div className="space-y-3">{children}</div>
    </section>
  );
}

/** Sticky footer pair: Cancel + loading-aware Submit. */
export function DrawerFooter({
  onCancel, submitLabel = 'Save', pending = false, disabled = false, hint, form,
}: {
  onCancel: () => void; submitLabel?: string; pending?: boolean; disabled?: boolean; hint?: string;
  /** id of the <form> in the drawer body that this sticky footer submits. */
  form?: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-[11px] text-slate-500">{hint ?? 'Esc closes without saving.'}</p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex h-9 items-center rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 transition-colors duration-150 hover:bg-slate-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          form={form}
          disabled={pending || disabled}
          className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#111C09] px-4 text-[12.5px] font-semibold text-white shadow-xs transition-colors duration-150 hover:bg-[#1E3110] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending && (
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden />
          )}
          {pending ? 'Saving…' : submitLabel}
        </button>
      </div>
    </div>
  );
}
