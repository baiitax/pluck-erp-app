'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BsExclamationTriangle } from 'react-icons/bs';

/**
 * Confirmation for irreversible, high-stakes actions: approve a PO, reject
 * stock, post a variance reconciliation, liquidate an investment, lock a fiscal
 * period, deactivate a user.
 *
 * The destructive button is never the default focus — Cancel is — so a stray
 * Enter cannot post a GL impact.
 */
export default function ConfirmDialog({
  open, onClose, onConfirm, title, description, confirmLabel = 'Confirm', cancelLabel = 'Cancel',
  tone = 'danger', icon, children, pending = false,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  icon?: ReactNode;
  /** Extra detail, e.g. the ledger effect of the action. */
  children?: ReactNode;
  pending?: boolean;
}) {
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    cancel.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const confirmCls = tone === 'danger'
    ? 'bg-rose-600 hover:bg-rose-700 text-white'
    : 'bg-[#111C09] hover:bg-[#1E3110] text-white';

  return createPortal(
    <div className="fixed inset-0 z-[130] grid place-items-center px-4 print:hidden" role="presentation">
      <button type="button" aria-label="Close dialog" onClick={onClose} tabIndex={-1}
        className="absolute inset-0 h-full w-full cursor-default bg-slate-950/35 backdrop-blur-[2px]" />
      <div role="dialog" aria-modal="true" aria-label={title}
        className="relative w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
        <div className="flex items-start gap-3">
          <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ring-1 ring-inset ${tone === 'danger' ? 'bg-rose-50 text-rose-600 ring-rose-600/15' : 'bg-[#0C8838]/10 text-[#0C8838] ring-[#0C8838]/15'}`}>
            {icon ?? <BsExclamationTriangle size={18} aria-hidden />}
          </span>
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-slate-900">{title}</h2>
            {description && <p className="mt-1 text-[12.5px] leading-5 text-slate-500">{description}</p>}
          </div>
        </div>

        {children && <div className="well mt-4 px-3 py-2.5 text-[12px] leading-5 text-slate-600">{children}</div>}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button ref={cancel} type="button" onClick={onClose}
            className="inline-flex h-9 items-center rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 transition-colors duration-150 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30">
            {cancelLabel}
          </button>
          <button type="button" onClick={onConfirm} disabled={pending}
            className={`inline-flex h-9 items-center gap-2 rounded-lg px-4 text-[12.5px] font-semibold shadow-xs transition-colors duration-150 disabled:opacity-60 ${confirmCls}`}>
            {pending && <span className="h-3 w-3 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
