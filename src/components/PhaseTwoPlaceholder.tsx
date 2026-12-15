import Link from 'next/link';
import { BsArrowRight, BsDatabase, BsTable } from 'react-icons/bs';

export interface PhaseTwoPlaceholderProps {
  title: string;
  summary: string;
  /** Physical PostgreSQL tables backing this screen (from prisma/schema.prisma). */
  tables: readonly string[];
  /** Audit views created in 0001_financial_constraints.sql, if any. */
  views?: readonly string[];
  /** Legacy PHP/MySQL source modules this screen replaces. */
  replaces: readonly string[];
  /** Key invariants/rules the Phase 2 build must honour on this screen. */
  rules: readonly string[];
}

/**
 * Phase 1 route stub. Every sidebar destination resolves to a real page that
 * documents exactly what Phase 2 must build, which tables it reads/writes,
 * and which invariants apply — so routes never 404 and the navigation map is
 * complete from day one.
 */
export default function PhaseTwoPlaceholder({
  title,
  summary,
  tables,
  views,
  replaces,
  rules,
}: PhaseTwoPlaceholderProps) {
  return (
    <div className="space-y-5">
      <div className="cfo-print-only mb-4 border-b border-slate-300 pb-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">
          Pluck Agro Allied Limited
        </p>
        <h2 className="text-lg font-bold text-black">{title}</h2>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-muted">
            Phase 2 module · route scaffolded
          </p>
          <h2 className="text-2xl font-bold tracking-tight text-cfo-ink">{title}</h2>
          <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-cfo-muted">{summary}</p>
        </div>
        <span className="cfo-pill cfo-pill-blue">Scaffold · Phase 1</span>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <section className="cfo-card cfo-card-pad lg:col-span-2">
          <header className="mb-3 flex items-center gap-2">
            <BsTable size={14} className="text-cfo-blue" aria-hidden />
            <h3 className="text-sm font-bold tracking-tight text-cfo-ink">Data contract</h3>
          </header>
          <p className="cfo-kpi-label mb-1.5">PostgreSQL tables</p>
          <ul className="flex flex-wrap gap-1.5">
            {tables.map((t) => (
              <li
                key={t}
                className="rounded-md border border-cfo-line bg-cfo-surface-2 px-2 py-0.5 font-mono text-[11px] text-cfo-ink"
              >
                {t}
              </li>
            ))}
          </ul>

          {views && views.length > 0 && (
            <>
              <p className="cfo-kpi-label mb-1.5 mt-4">Audit views</p>
              <ul className="flex flex-wrap gap-1.5">
                {views.map((v) => (
                  <li
                    key={v}
                    className="rounded-md border border-cfo-blue/20 bg-cfo-blue-soft px-2 py-0.5 font-mono text-[11px] text-cfo-blue"
                  >
                    {v}
                  </li>
                ))}
              </ul>
            </>
          )}

          <p className="cfo-kpi-label mb-1.5 mt-4">Invariants this screen must honour</p>
          <ul className="space-y-1.5">
            {rules.map((r) => (
              <li key={r} className="flex gap-2 text-[12px] leading-relaxed text-cfo-ink">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cfo-green" aria-hidden />
                <span>{r}</span>
              </li>
            ))}
          </ul>
        </section>

        <aside className="space-y-5">
          <section className="cfo-card cfo-card-pad">
            <header className="mb-2 flex items-center gap-2">
              <BsDatabase size={14} className="text-cfo-orange" aria-hidden />
              <h3 className="text-sm font-bold tracking-tight text-cfo-ink">Replaces legacy</h3>
            </header>
            <ul className="space-y-1.5">
              {replaces.map((m) => (
                <li key={m} className="font-mono text-[11px] text-cfo-muted">
                  {m}
                </li>
              ))}
            </ul>
          </section>

          <section className="cfo-card cfo-card-pad">
            <h3 className="mb-2 text-sm font-bold tracking-tight text-cfo-ink">Foundation is live</h3>
            <p className="text-[12px] leading-relaxed text-cfo-muted">
              Schema, CHECK constraints, audit views, Decimal.js money library and RBAC
              matrix are delivered in Phase 1. This route renders its Phase 2 CRUD,
              approval workflow and exports on top of them.
            </p>
            <Link
              href="/"
              className="mt-3 inline-flex items-center gap-1.5 text-[12px] font-semibold text-cfo-blue hover:underline"
            >
              Back to CFO Control Center <BsArrowRight size={12} aria-hidden />
            </Link>
          </section>
        </aside>
      </div>
    </div>
  );
}
