'use client';

import { useEffect, useState } from 'react';
import { BsCheck2Circle, BsExclamationOctagon, BsInfoCircle, BsXLg } from 'react-icons/bs';

export type ToastTone = 'success' | 'error' | 'info';
export interface ToastPayload { message: string; tone?: ToastTone; detail?: string }

/** Fire a toast from anywhere (client components) after a mutation. */
export function toast(payload: ToastPayload) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ToastPayload>('pluck:toast', { detail: payload }));
}

const TONES: Record<ToastTone, { cls: string; icon: React.ReactNode }> = {
  success: { cls: 'border-emerald-200 bg-white text-emerald-900', icon: <BsCheck2Circle className="text-emerald-600" size={15} aria-hidden /> },
  error: { cls: 'border-rose-200 bg-white text-rose-900', icon: <BsExclamationOctagon className="text-rose-600" size={15} aria-hidden /> },
  info: { cls: 'border-slate-200 bg-white text-slate-900', icon: <BsInfoCircle className="text-[#0C8838]" size={15} aria-hidden /> },
};

/**
 * Non-blocking mutation feedback. Bottom-right on desktop, top-centre on
 * phones, never blocking the next keystroke, auto-dismissed after 5s and
 * dismissible by hand.
 */
export default function ToastViewport() {
  const [items, setItems] = useState<Array<ToastPayload & { id: number }>>([]);

  useEffect(() => {
    let seq = 0;
    const onToast = (event: Event) => {
      const detail = (event as CustomEvent<ToastPayload>).detail;
      const id = ++seq;
      setItems((prev) => [...prev.slice(-3), { ...detail, id }]);
      window.setTimeout(() => setItems((prev) => prev.filter((item) => item.id !== id)), 5000);
    };
    window.addEventListener('pluck:toast', onToast);
    return () => window.removeEventListener('pluck:toast', onToast);
  }, []);

  if (items.length === 0) return null;

  return (
    <div
      className="pointer-events-none fixed inset-x-3 top-3 z-[200] flex flex-col gap-2 sm:inset-x-auto sm:bottom-4 sm:right-4 sm:top-auto print:hidden"
      role="status"
      aria-live="polite"
    >
      {items.map((item) => {
        const tone = TONES[item.tone ?? 'info'];
        return (
          <div
            key={item.id}
            className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 shadow-[0_12px_32px_-12px_rgba(15,23,42,0.28)] animate-[toast-in_160ms_ease-out_both] sm:min-w-[280px] sm:max-w-sm ${tone.cls}`}
          >
            <span className="mt-0.5 shrink-0">{tone.icon}</span>
            <div className="min-w-0 flex-1">
              <p className="text-[12.5px] font-semibold leading-5">{item.message}</p>
              {item.detail && <p className="mt-0.5 text-[11px] leading-4 text-slate-500">{item.detail}</p>}
            </div>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => setItems((prev) => prev.filter((entry) => entry.id !== item.id))}
              className="shrink-0 rounded p-0.5 text-slate-400 hover:text-slate-700"
            >
              <BsXLg size={11} />
            </button>
          </div>
        );
      })}
      <style>{`@keyframes toast-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:translateY(0)}}`}</style>
    </div>
  );
}
