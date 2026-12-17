import type { Metadata } from 'next';
import { BsExclamationTriangle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import RecordActions from '@/components/ui/RecordActions';
import { toFormValues } from '@/lib/crud/spec';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Section from '@/components/ui/Section';
import Money from '@/components/ui/Money';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { Decimal, kgFormat, moneyCompact } from '@/lib/money';

export const metadata: Metadata = { title: 'Waste / By-Product Sales' };

export default async function WasteSalesPage() {
  const session = await requirePermissionOrRedirect('waste.read');
  const canCapture = sessionCan(session, 'waste.capture');

  // Only the sales list is read now that posting is closed — the product
  // lookup existed solely to populate the capture form's dropdown.
  const res = await runQuery(async () => {
    const sales = await db.wasteSale.findMany({
      orderBy: [{ saleDate: 'desc' }, { createdAt: 'desc' }],
      take: 150,
      select: {
        id: true, salesRef: true, saleDate: true, wasteGrade: true, qtyKg: true, unitPriceNgn: true, totalAmountNgn: true, customerName: true, notes: true,
        product: { select: { legacyCode: true, name: true } },
        recordedBy: { select: { fullName: true } },
      },
    });
    return { sales };
  }, 'WasteSales');

  const totalNgn = res.ok ? res.data.sales.reduce((a, s) => a.plus(s.totalAmountNgn.toString()), new Decimal(0)) : new Decimal(0);
  const totalKg = res.ok ? res.data.sales.reduce((a, s) => a.plus(s.qtyKg.toString()), new Decimal(0)) : new Decimal(0);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="By-Product & Waste Monetisation"
        description="Historical waste sales are shown below. New postings are disabled until proceeds destination and per-grade stock controls are implemented."
      />
      {!res.ok ? (
        <DataUnavailable message="Waste sales could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Recorded Sales (recent)</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-green">{moneyCompact(totalNgn, 'NGN')}</p></div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Volume Sold (recent)</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{kgFormat(totalKg)}</p></div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Entries Shown</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{res.data.sales.length}</p></div>
          </div>

          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (s) => <span className="font-mono text-[11px] font-semibold">{s.salesRef}</span> },
              { key: 'date', header: 'Date', render: (s) => s.saleDate.toLocaleDateString('en-GB') },
              { key: 'product', header: 'Product', render: (s) => `${s.product.legacyCode} · ${s.product.name}` },
              { key: 'grade', header: 'Waste grade', render: (s) => <span className="cfo-pill cfo-pill-slate">{s.wasteGrade.replaceAll('_', ' ')}</span> },
              { key: 'qty', header: 'Qty', num: true, render: (s) => <span className="font-semibold">{kgFormat(s.qtyKg)}</span> },
              { key: 'unit', header: 'Unit price', num: true, render: (s) => <Money value={s.unitPriceNgn} currency="NGN" /> },
              { key: 'total', header: 'Total', num: true, render: (s) => <Money value={s.totalAmountNgn} currency="NGN" className="font-bold" /> },
              { key: 'customer', header: 'Buyer', render: (s) => s.customerName },
              { key: 'by', header: 'By', render: (s) => s.recordedBy.fullName },
              { key: 'actions', header: '', className: 'w-10', render: (s) => (
                <RecordActions
                  entity="wasteSale"
                  id={s.id}
                  reference={s.salesRef}
                  status="POSTED"
                  values={toFormValues('wasteSale', s)}
                />
              ) },
            ]}
            rows={res.data.sales}
            rowKey={(s) => s.id}
            empty="No waste sales recorded."
          />

          {canCapture && (
            <Section title="Record Waste Sale">
              <div className="flex items-start gap-2 rounded-xl border border-cfo-orange/40 bg-cfo-orange-soft px-4 py-3">
                <BsExclamationTriangle size={13} className="mt-0.5 shrink-0 text-cfo-orange" aria-hidden />
                <p className="text-[12px] leading-relaxed text-cfo-ink">
                  <strong>Posting is closed.</strong> A waste sale books revenue, so it needs a traceable
                  proceeds destination — a bank account or the petty-cash float the cash landed in — recorded on
                  the same transaction. The schema has no such column yet, so no capture form is offered: it
                  would only fail on submit. The legacy sales above remain fully readable, and the by-product
                  stock they consumed is already reflected in the waste ledger.
                </p>
              </div>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
