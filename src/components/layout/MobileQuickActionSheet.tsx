'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { logoutAction } from '@/actions/auth-actions';

export type MobileSheetLink = { label: string; href: string; count?: number | null };

export default function MobileQuickActionSheet({ title, links, open, onClose, showAccount = false }: {
  title: string; links: MobileSheetLink[]; open: boolean; onClose: () => void; showAccount?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={ref} aria-label={title} onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none bg-transparent p-0 backdrop:bg-slate-950/60 lg:hidden print:hidden">
      <div className="absolute inset-x-0 bottom-0 max-h-[85dvh] overflow-y-auto rounded-t-3xl bg-white px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-2xl">
        <div className="flex items-center justify-between gap-3"><h2 className="text-lg font-bold text-slate-950">{title}</h2><button type="button" onClick={onClose} className="min-h-12 min-w-12 rounded-xl text-slate-800 active:scale-95" aria-label="Close sheet">✕</button></div>
        <nav aria-label={title} className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {links.map((link) => <Link key={`${link.href}-${link.label}`} href={link.href} onClick={onClose} className="flex min-h-12 items-center justify-between gap-3 rounded-xl border border-slate-200 px-4 py-3 font-semibold text-slate-900 active:scale-95"><span>{link.label}</span>{link.count !== undefined && <span className="tabular-nums text-sm text-slate-700">{link.count === null ? 'Unavailable' : link.count}</span>}</Link>)}
          {showAccount && <Link href="/profile" onClick={onClose} className="flex min-h-12 items-center rounded-xl border border-slate-200 px-4 font-semibold text-slate-900">My profile</Link>}
        </nav>
        {showAccount && <form action={logoutAction} className="mt-3"><button type="submit" className="min-h-12 w-full rounded-xl bg-slate-900 px-4 text-left font-semibold text-white">Sign out</button></form>}
      </div>
    </dialog>
  );
}
