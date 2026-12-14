import type { ReactNode } from 'react';

/** Card section with an optional eyebrow, description and right-side actions. */
export default function Section({
  title, description, actions, children, tone = 'plain', id,
}: {
  title: string; description?: string; actions?: ReactNode; children: ReactNode;
  tone?: 'plain' | 'warn' | 'good'; id?: string;
}) {
  const ring =
    tone === 'warn' ? 'border-cfo-orange/40 bg-cfo-orange-soft'
    : tone === 'good' ? 'border-cfo-green/30 bg-cfo-green-soft'
    : 'bg-cfo-surface';
  return (
    <section id={id} className={`cfo-card ${ring} overflow-hidden`}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3">
        <div className="min-w-0">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">{title}</h3>
          {description && <p className="mt-0.5 max-w-3xl text-[11.5px] leading-relaxed text-cfo-muted">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}
