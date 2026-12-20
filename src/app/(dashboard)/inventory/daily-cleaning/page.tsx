import type { Metadata } from 'next';
import Link from 'next/link';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import CleaningLogForm from '@/components/forms/CleaningLogForm';
import { createCleaningLogAction } from '@/actions/factory';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat, pct, toDecimal } from '@/lib/money';
import { wasteBreakdown, type WasteBreakdown } from '@/lib/milling-mass-balance';

export const metadata: Metadata = { title: 'Daily Cleaning' };

async function getPageData() {
  const [logs, products] = await Promise.all([
    db.dailyCleaningLog.findMany({
      orderBy: [{ productionDate: 'desc' }, { createdAt: 'desc' }],
      take: 120,
      select: {
        id: true, logRef: true, productionDate: true, rawUsedKg: true, cleanOutputKg: true,
        redGumKg: true, dangerKg: true, stoneGumKg: true, tsakiKg: true, dustKg: true, grade3Kg: true, powderKg: true, grade2SpecialKg: true, unseenLossKg: true,
        status: true, isReconciliationAdjustment: true,
        product: { select: { legacyCode: true, name: true } },
        recordedBy: { select: { fullName: true } },
      },
    }),
    db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true } }),
  ]);
  // Same definition the document prints on: the eight by-product grades with
  // their share of the waste and of the raw feed.
  const breakdown = wasteBreakdown(
    logs.map((log) => ({
      rawUsedKg: log.rawUsedKg.toString(),
      cleanOutputKg: log.cleanOutputKg.toString(),
      unseenLossKg: log.unseenLossKg.toString(),
      redGumKg: log.redGumKg.toString(),
      dangerKg: log.dangerKg.toString(),
      stoneGumKg: log.stoneGumKg.toString(),
      tsakiKg: log.tsakiKg.toString(),
      dustKg: log.dustKg.toString(),
      grade3Kg: log.grade3Kg.toString(),
      powderKg: log.powderKg.toString(),
      grade2SpecialKg: log.grade2SpecialKg.toString(),
    })),
  );
  return { logs, products, breakdown };
}

export default async function DailyCleaningPage() {
  const session = await requirePermissionOrRedirect('cleaning.read');
  const canCapture = sessionCan(session, 'cleaning.capture');
  const res = await runQuery(getPageData, 'DailyCleaning');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Milling & Warehouse"
        title="Daily Cleaning & Milling Log"
        description="Each cleaning run records raw input, clean output and the eight by-product grades; unseen loss is the balancing figure (raw − clean − Σ by-products) and is computed for you. The balance shows live before submission; approval posts the movement to stock."
        actions={<Link href="/inventory/daily-cleaning/approve" className="inline-flex h-9 items-center rounded-lg border border-cfo-line bg-white px-3 text-[12px] font-semibold text-cfo-ink">Approval Queue →</Link>}
      />
      {!res.ok ? (
        <DataUnavailable message="Cleaning log could not be loaded." detail={res.error} />
      ) : (
        <>
          {canCapture && (
            <Section title="New Cleaning Log" description="Mass balance: clean output + all by-products may never exceed raw input.">
              <CleaningLogForm action={createCleaningLogAction} products={res.data.products} />
            </Section>
          )}

          <Section
            title="Waste generated — by grade"
            description="Where the raw went. Shares are of the waste total and of the raw feed; unseen loss is the balancing figure, not a waste grade."
          >
            <WasteByGrade breakdown={res.data.breakdown} />
          </Section>

          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (l) => <span className="font-mono text-[11px] font-semibold">{l.logRef}</span> },
              { key: 'date', header: 'Date', render: (l) => l.productionDate.toLocaleDateString('en-GB') },
              { key: 'product', header: 'Product', render: (l) => `${l.product.legacyCode} · ${l.product.name}` },
              { key: 'raw', header: 'Raw', num: true, render: (l) => kgFormat(l.rawUsedKg) },
              { key: 'clean', header: 'Clean', num: true, render: (l) => kgFormat(l.cleanOutputKg) },
              { key: 'yield', header: 'Yield', num: true, render: (l) => pct(l.cleanOutputKg, l.rawUsedKg, 2) },
              { key: 'waste', header: 'By-products', num: true, render: (l) => kgFormat(
                toDecimal(l.redGumKg.toString()).plus(l.dangerKg.toString()).plus(l.stoneGumKg.toString()).plus(l.tsakiKg.toString()).plus(l.dustKg.toString()).plus(l.grade3Kg.toString()).plus(l.powderKg.toString()).plus(l.grade2SpecialKg.toString()),
              ) },
              { key: 'unseen', header: 'Unseen', num: true, render: (l) => kgFormat(l.unseenLossKg) },
              { key: 'status', header: 'Status', render: (l) => <><Pill status={l.status} />{l.isReconciliationAdjustment && <span className="ml-1 cfo-pill cfo-pill-blue">Recon</span>}</> },
            ]}
            rows={res.data.logs}
            rowKey={(l) => l.id}
            empty="No cleaning logs yet."
          />
        </>
      )}
    </div>
  );
}

/** Grade-by-grade waste summary for the loaded logs. */
function WasteByGrade({ breakdown }: { breakdown: WasteBreakdown }) {
  if (breakdown.empty) {
    return <p className="text-[12px] text-slate-500">No waste generated in the loaded logs yet.</p>;
  }
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-3">
        <div className="rounded-lg border border-slate-200 p-3">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Total waste (8 grades)</p>
          <p className="mt-1 tabular text-[15px] font-bold text-slate-900">{kgFormat(breakdown.byProductKg)}</p>
          <p className="text-[11px] text-slate-500">{breakdown.byProductMt}</p>
        </div>
        <div className="rounded-lg border border-slate-200 p-3">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Largest grade</p>
          <p className="mt-1 text-[15px] font-bold text-slate-900">{breakdown.dominant?.label ?? '—'}</p>
          <p className="text-[11px] text-slate-500">{breakdown.dominant ? `${breakdown.dominant.sharePct} of waste` : ''}</p>
        </div>
        <div className="rounded-lg border border-slate-200 p-3">
          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Unseen loss (balancing)</p>
          <p className="mt-1 tabular text-[15px] font-bold text-slate-900">{kgFormat(breakdown.unseenKg)}</p>
          <p className="text-[11px] text-slate-500">{breakdown.unseenPct} of raw</p>
        </div>
      </div>
      <div className="overflow-x-auto print:overflow-visible">
        <table className="cfo-table w-full">
          <thead>
            <tr>
              <th className="text-left">Waste grade</th>
              <th className="text-right">Weight kg</th>
              <th className="text-right">Weight MT</th>
              <th className="text-right">% of waste</th>
              <th className="text-right">% of raw</th>
            </tr>
          </thead>
          <tbody>
            {breakdown.rows.map((row) => (
              <tr key={row.key}>
                <td className="text-[12px] font-medium text-slate-800">{row.label}</td>
                <td className="cfo-num">{kgFormat(row.kg)}</td>
                <td className="cfo-num">{row.mt}</td>
                <td className="cfo-num">{row.sharePct}</td>
                <td className="cfo-num">{row.rawPct}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
