import Link from 'next/link';
import type { ReactNode } from 'react';

import { moneyNGN } from '@/lib/money';
import type { DailyReportPayload } from '@/lib/farm-daily-report';

/**
 * The Farm Daily Report as a document.
 *
 * Shared by the on-screen page, the print stylesheet and the PDF route, so the
 * number a manager reads on screen is the number the PDF carries. It reads a
 * FROZEN `DailyReportPayload` — nothing here queries the database.
 *
 * Print: the page is A4-friendly (no fixed widths, safe breaks between
 * sections, the chrome hidden) so "print to PDF" from the browser produces a
 * clean document even before the server PDF is downloaded.
 */

const money = (v: string) => moneyNGN(v, { code: false });

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="break-inside-avoid rounded-xl border border-[#DDE3DA] bg-white print:rounded-none print:border-slate-400 print:shadow-none">
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#DDE3DA] px-4 py-2.5 print:border-slate-300">
        <h3 className="text-[13px] font-bold text-[#14200D]">{title}</h3>
        {note && <span className="text-[10.5px] text-[#5F6B57]">{note}</span>}
      </header>
      {children}
    </section>
  );
}

function Stat({ label, value, sub, tone = 'neutral' }: { label: string; value: string; sub?: string; tone?: 'neutral' | 'good' | 'warn' | 'bad' }) {
  const cls = { neutral: 'text-[#14200D]', good: 'text-[#0C8838]', warn: 'text-[#C68A12]', bad: 'text-rose-700' }[tone];
  return (
    <div className="rounded-xl border border-[#DDE3DA] bg-white p-3 print:rounded-none print:border-slate-400">
      <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#5F6B57]">{label}</p>
      <p className={`num mt-1.5 break-words text-[17px] font-bold leading-6 ${cls}`}>{value}</p>
      {sub && <p className="mt-1 text-[10.5px] leading-4 text-[#5F6B57]">{sub}</p>}
    </div>
  );
}

export default function FarmDailyReportBody({
  payload,
  reportDate,
  siteLabel,
  version,
  status,
  reportRef,
  preparedByName,
  generatedAt,
}: {
  payload: DailyReportPayload;
  reportDate: string;
  siteLabel: string;
  version: number;
  status: string;
  reportRef: string;
  preparedByName?: string | null;
  generatedAt?: string;
}) {
  const h = payload.headline;
  const dateLabel = new Date(`${reportDate}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'long', day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC',
  });

  return (
    <article className="space-y-5 text-[#14200D]" aria-label={`Farm daily report for ${reportDate}`}>
      <header className="rounded-2xl border border-[#DDE3DA] bg-[#F5F7F4] p-5 print:rounded-none print:border-slate-400">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#0C8838]">Pluck Agro Allied Limited · Poultry Farm Division</p>
        <h2 className="mt-1.5 text-xl font-semibold tracking-[-0.02em] sm:text-2xl">Farm Daily Report</h2>
        <p className="mt-1 text-[13px] font-medium text-[#14200D]">{dateLabel}</p>
        <p className="mt-0.5 text-[12px] text-[#5F6B57]">{siteLabel}</p>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-1.5 text-[11px] sm:grid-cols-4">
          <div><dt className="font-semibold uppercase tracking-[0.06em] text-[#5F6B57]">Reference</dt><dd className="num mt-0.5">{reportRef}</dd></div>
          <div><dt className="font-semibold uppercase tracking-[0.06em] text-[#5F6B57]">Version</dt><dd className="num mt-0.5">v{version}</dd></div>
          <div><dt className="font-semibold uppercase tracking-[0.06em] text-[#5F6B57]">Status</dt><dd className="mt-0.5">{status === 'SUPERSEDED' ? 'Superseded — a later version exists' : 'Current'}</dd></div>
          <div><dt className="font-semibold uppercase tracking-[0.06em] text-[#5F6B57]">Prepared by</dt><dd className="mt-0.5">{preparedByName ?? '—'}</dd></div>
          {generatedAt && (
            <div className="col-span-2 sm:col-span-4">
              <dt className="font-semibold uppercase tracking-[0.06em] text-[#5F6B57]">Generated</dt>
              <dd className="num mt-0.5">{new Date(generatedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</dd>
            </div>
          )}
        </dl>
      </header>

      {/* Headline — the day at a glance */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Closing population" value={h.closingBirds.toLocaleString()} sub={`${h.liveFlocks} live flock(s)`} tone="good" />
        <Stat label="Intake today" value={h.intakeHeads.toLocaleString()} sub="Birds brought onto the farm" />
        <Stat label="Mortality / culled" value={`${h.mortality.toLocaleString()} / ${h.culled.toLocaleString()}`} sub="Pen logs for the day" tone={h.mortality > 0 ? 'warn' : 'neutral'} />
        <Stat label="Eggs collected" value={payload.eggs.collected.toLocaleString()} sub={payload.eggs.crateDisplay} />
        <Stat label="Good salable eggs" value={payload.eggs.goodSalable.toLocaleString()} sub={`Average hen-day ${payload.eggs.avgHenDayPct}%`} />
        <Stat label="Gate sales recognised" value={money(payload.cash.gateSalesNgn)} sub={`${payload.cash.gateSalesCount} approved order(s)`} tone="good" />
        <Stat label="Farm expenses" value={money(payload.cash.farmExpensesNgn)} sub={`${payload.cash.farmExpensesCount} expense(s)`} />
        <Stat label="Farm valuation" value={money(payload.valuation.farmValuationNgn)} sub="IAS 41 + IAS 2 carrying value" tone="good" />
      </div>

      {/* Alerts */}
      <Section title="Alerts for this day" note={`${payload.alerts.length} raised`}>
        {payload.alerts.length === 0 ? (
          <p className="px-4 py-4 text-[12.5px] text-[#5F6B57]">No alerts — mortality within cap, every collection recorded, no unapproved sale.</p>
        ) : (
          <ul className="divide-y divide-[#EFF3ED]">
            {payload.alerts.map((a, i) => (
              <li key={i} className="flex items-start gap-2.5 px-4 py-2.5 text-[12px] leading-5">
                <span className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wide ${
                  a.level === 'CRITICAL' ? 'bg-rose-100 text-rose-800' : a.level === 'WARNING' ? 'bg-amber-100 text-amber-900' : 'bg-[#EFF3ED] text-[#2C4418]'
                }`}>{a.level}</span>
                <span>{a.message}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {/* Per-flock line — the heart of the day */}
      <Section title="Flock-by-flock record" note={`${payload.flocks.length} flock(s) with activity`}>
        {payload.flocks.length === 0 ? (
          <p className="px-4 py-5 text-[12.5px] text-[#5F6B57]">No flock had a pen log, egg collection or intake on this day.</p>
        ) : (
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th>Batch</th><th>House</th><th>Type</th><th>Wk</th>
                  <th className="text-right">Opening</th><th className="text-right">Intake</th>
                  <th className="text-right">Mortality</th><th className="text-right">Culled</th>
                  <th className="text-right">Closing</th>
                  <th className="text-right">Mort. %</th>
                  <th className="text-right">Feed kg</th>
                  <th className="text-right">Eggs</th>
                  <th className="text-right">Good eggs</th>
                  <th className="text-right">Hen-day %</th>
                </tr>
              </thead>
              <tbody>
                {payload.flocks.map((f) => (
                  <tr key={f.batchRef}>
                    <td className="font-mono text-[11px] font-semibold">{f.batchRef}</td>
                    <td className="text-[11.5px]">{f.house}</td>
                    <td className="text-[11px]">{f.flockType}</td>
                    <td className="num">{f.ageWeeks ?? '—'}</td>
                    <td className="cfo-num">{f.openingBirds.toLocaleString()}</td>
                    <td className="cfo-num">{f.intakeToday > 0 ? f.intakeToday.toLocaleString() : '—'}</td>
                    <td className={`cfo-num ${f.abnormal ? 'font-bold text-rose-700' : ''}`}>{f.mortality.toLocaleString()}</td>
                    <td className="cfo-num">{f.culled.toLocaleString()}</td>
                    <td className="cfo-num font-semibold">{f.closingBirds.toLocaleString()}</td>
                    <td className={`cfo-num ${f.abnormal ? 'font-bold text-rose-700' : ''}`}>{f.mortalityPct}%</td>
                    <td className="cfo-num">{Number(f.feedKg).toLocaleString('en-GB', { maximumFractionDigits: 1 })}</td>
                    <td className="cfo-num">{f.eggsCollected > 0 ? f.eggsCollected.toLocaleString() : '—'}</td>
                    <td className="cfo-num">{f.goodSalableEggs > 0 ? f.goodSalableEggs.toLocaleString() : '—'}</td>
                    <td className="cfo-num">{f.eggsCollected > 0 ? `${f.henDayPct}%` : '—'}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-[#DDE3DA] font-semibold">
                  <td colSpan={4} className="text-[11.5px]">Totals</td>
                  <td className="cfo-num">{payload.flocks.reduce((a, f) => a + f.openingBirds, 0).toLocaleString()}</td>
                  <td className="cfo-num">{h.intakeHeads.toLocaleString()}</td>
                  <td className="cfo-num">{h.mortality.toLocaleString()}</td>
                  <td className="cfo-num">{h.culled.toLocaleString()}</td>
                  <td className="cfo-num">{h.closingBirds.toLocaleString()}</td>
                  <td className="cfo-num">—</td>
                  <td className="cfo-num">{Number(payload.feedVet.feedConsumedKg).toLocaleString('en-GB', { maximumFractionDigits: 1 })}</td>
                  <td className="cfo-num">{payload.eggs.collected.toLocaleString()}</td>
                  <td className="cfo-num">{payload.eggs.goodSalable.toLocaleString()}</td>
                  <td className="cfo-num">{payload.eggs.avgHenDayPct}%</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Section>

      {/* Eggs */}
      <Section title="Egg collection detail" note={payload.eggs.crateDisplay}>
        {payload.eggs.rows.length === 0 ? (
          <p className="px-4 py-5 text-[12.5px] text-[#5F6B57]">No egg collection recorded for this day.</p>
        ) : (
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead><tr><th>Collection</th><th>Batch</th><th className="text-right">Total eggs</th><th className="text-right">Good salable</th><th className="text-right">Hen-day %</th></tr></thead>
              <tbody>
                {payload.eggs.rows.map((e) => (
                  <tr key={e.collectionRef}>
                    <td className="font-mono text-[11px]">{e.collectionRef}</td>
                    <td className="font-mono text-[11px]">{e.batchRef}</td>
                    <td className="cfo-num">{e.totalEggs.toLocaleString()}</td>
                    <td className="cfo-num">{e.goodEggs.toLocaleString()}</td>
                    <td className="cfo-num">{e.henDayPct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="px-4 py-2.5 text-[11px] text-[#5F6B57]">
          Cracked {payload.eggs.cracked.toLocaleString()} · broken/spoiled {payload.eggs.broken.toLocaleString()} — these never reach the egg room and carry no value.
        </p>
      </Section>

      {/* Feed & vet */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Feed & veterinary draw">
          <dl className="divide-y divide-[#EFF3ED] text-[12.5px]">
            <div className="flex items-center justify-between px-4 py-2"><dt>Feed consumed</dt><dd className="num font-semibold">{Number(payload.feedVet.feedConsumedKg).toLocaleString('en-GB', { maximumFractionDigits: 1 })} kg</dd></div>
            <div className="flex items-center justify-between px-4 py-2"><dt>Medication cost (from pen logs)</dt><dd className="num">{money(payload.feedVet.medicationCostNgn)}</dd></div>
            <div className="flex items-center justify-between px-4 py-2"><dt>Approved input receipts</dt><dd className="num">{payload.feedVet.inputReceipts} · {money(payload.feedVet.inputReceiptsNgn)}</dd></div>
          </dl>
        </Section>

        <Section title="Cash movement">
          <dl className="divide-y divide-[#EFF3ED] text-[12.5px]">
            <div className="flex items-center justify-between px-4 py-2"><dt>Gate sales recognised</dt><dd className="num font-semibold text-[#0C8838]">{money(payload.cash.gateSalesNgn)}</dd></div>
            <div className="flex items-center justify-between px-4 py-2"><dt>Gate sales still pending approval</dt><dd className="num text-[#C68A12]">{payload.cash.pendingSalesCount} · {money(payload.cash.pendingSalesNgn)}</dd></div>
            <div className="flex items-center justify-between px-4 py-2"><dt>Farm expenses booked</dt><dd className="num">{money(payload.cash.farmExpensesNgn)}</dd></div>
          </dl>
        </Section>
      </div>

      {/* Valuation */}
      <Section title="Closing carrying value (IAS 41 / IAS 2)" note="Basis of the Farm Valuation">
        <dl className="divide-y divide-[#EFF3ED] text-[12.5px]">
          <div className="flex items-center justify-between px-4 py-2"><dt>Biological assets — flocks at carrying value</dt><dd className="num">{money(payload.valuation.biologicalAssetsNgn)}</dd></div>
          <div className="flex items-center justify-between px-4 py-2"><dt>Egg room stock at moving-average cost</dt><dd className="num">{money(payload.valuation.eggRoomStockNgn)}</dd></div>
          <div className="flex items-center justify-between px-4 py-2"><dt>Feed &amp; vet store at moving-average cost</dt><dd className="num">{money(payload.valuation.feedVetStoreNgn)}</dd></div>
          <div className="flex items-center justify-between bg-[#F5F7F4] px-4 py-2.5 font-bold"><dt>Farm valuation — total</dt><dd className="num">{money(payload.valuation.farmValuationNgn)}</dd></div>
        </dl>
      </Section>

      {/* Notes */}
      {payload.flocks.some((f) => f.notes) && (
        <Section title="Pen log notes">
          <ul className="divide-y divide-[#EFF3ED]">
            {payload.flocks.filter((f) => f.notes).map((f) => (
              <li key={f.batchRef} className="px-4 py-2 text-[12px] leading-5">
                <span className="font-mono text-[11px] font-semibold">{f.batchRef}</span> — {f.notes}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* Sources */}
      <section className="rounded-xl border border-dashed border-[#C8D4C3] bg-[#F5F7F4] px-4 py-3 print:border-slate-400">
        <h3 className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#5F6B57]">Sources behind every figure</h3>
        <ul className="mt-1.5 space-y-0.5">
          {payload.sources.map((s) => (
            <li key={s} className="font-mono text-[10px] leading-4 text-[#5F6B57]">{s}</li>
          ))}
        </ul>
        <p className="mt-2 text-[10.5px] leading-4 text-[#5F6B57]">
          Frozen at {generatedAt ? new Date(generatedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'generation'}. A later correction to a pen log does not change this document; re-generating the day creates a new version and marks this one superseded.
        </p>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DDE3DA] bg-white px-4 py-3 print:hidden">
        <p className="text-[11px] text-[#5F6B57]">
          Need the previous version? <Link href="/farm/daily-report#archive" className="font-semibold text-[#0C8838] hover:underline">Open the archive</Link>
        </p>
        <Link href={`/farm/daily-report?date=${reportDate}`} className="text-[11.5px] font-bold text-[#0C8838] hover:underline">
          Back to the day
        </Link>
      </div>
    </article>
  );
}
