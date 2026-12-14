import type { ReactNode } from 'react';

export default function PageHeader({
  eyebrow, title, description, actions, printTitle,
}: {
  eyebrow?: string; title: string; description?: string; actions?: ReactNode; printTitle?: string;
}) {
  return (
    <>
      <div className="cfo-print-only mb-4 border-b border-slate-300 pb-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">Pluck Agro Allied Limited</p>
        <h2 className="text-lg font-bold text-black">{printTitle ?? title}</h2>
      </div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          {eyebrow && <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-muted">{eyebrow}</p>}
          <h2 className="text-2xl font-bold tracking-tight text-cfo-ink">{title}</h2>
          {description && <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-cfo-muted">{description}</p>}
        </div>
        {actions && <div className="cfo-actions flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </>
  );
}
