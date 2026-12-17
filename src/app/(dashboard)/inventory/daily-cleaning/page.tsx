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
  return { logs, products };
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
