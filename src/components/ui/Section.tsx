import type { ReactNode } from 'react';

/** Card section with an optional eyebrow, description and right-side actions. */
export default function Section({
  title, description, actions, children, tone = 'plain', id,
}: {
  title: string; description?: string; actions?: ReactNode; children: ReactNode;
  tone?: 'plain' | 'warn' | 'good'; id?: string;
}) {
  const ring =
    tone === 'warn' ? 'border-amber-200/80'
    : tone === 'good' ? 'border-emerald-200/80'
    : '';
  return (
    <section id={id} className={`surface overflow-hidden ${ring}`}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 px-4 py-3">
        <div className="min-w-0">
          <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-slate-900">{title}</h3>
          {description && <p className="mt-0.5 max-w-3xl text-[11.5px] leading-relaxed text-slate-500">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}
