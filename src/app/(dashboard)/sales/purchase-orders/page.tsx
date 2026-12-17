import type { Metadata } from 'next';
import Link from 'next/link';
import { BsCheckCircle, BsClipboardCheck, BsTruck, BsWallet2 } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import KpiStatCard from '@/components/ui/KpiStatCard';
import PoProgressBars from '@/components/sales/PoProgressBars';
import CreatePoDrawer from '@/components/sales/CreatePoDrawer';
import RecordActions from '@/components/ui/RecordActions';
import DocLink from '@/components/ui/DocLink';
import PdfLink from '@/components/ui/PdfLink';
import { toFormValues } from '@/lib/crud/spec';
import { createPurchaseOrderAction } from '@/actions/sales';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { Decimal, kgFormat, moneyNGN, moneyUSD, toDecimal } from '@/lib/money';
import { getDealBasis, getPoProgressMap } from '@/lib/queries/sales-progress';

export const metadata: Metadata = { title: 'Purchase Orders' };

async function getPageData() {
  const [pos, customers, products, banks, progress, basis] = await Promise.all([
    db.purchaseOrder.findMany({
      orderBy: [{ poDate: 'desc' }, { createdAt: 'desc' }],
      take: 150,
      select: {
        id: true, poNumber: true, poDate: true, currency: true, unitPrice: true, totalAmount: true, freightAmount: true, incoterms: true, qtyKg: true,
        bagsCount: true, bagSizeKg: true, paymentStatus: true, fulfillmentStatus: true, status: true, notes: true,
        customer: { select: { buyerName: true, companyName: true } },
        product: { select: { legacyCode: true, name: true } },
        createdBy: { select: { fullName: true } },
      },
    }),
    db.customer.findMany({ where: { isActive: true }, orderBy: { buyerName: 'asc' }, select: { id: true, buyerName: true, companyName: true } }),
    db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true } }),
    db.bankAccount.findMany({ where: { isActive: true }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, currency: true, accountNumber: true } }),
    getPoProgressMap(),
    // The costing engine is allowed to fail without taking the ledger down.
    getDealBasis().catch(() => null),
  ]);
  return { pos, customers, products, banks, progress, basis };
}

export default async function PurchaseOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ po?: string }>;
}) {
  const session = await requirePermissionOrRedirect('po.read');
  const canCapture = sessionCan(session, 'po.capture');
  const res = await runQuery(getPageData, 'PurchaseOrders');
  const today = new Date().toISOString().slice(0, 10);
  // A Control Center exception deep-links here with `?po=<id>`. Pin that PO to
  // the top of the table so the reader does not have to hunt for it.
  const focusPoId = (await searchParams).po ?? null;

  const rows = res.ok ? res.data.pos : [];
  if (focusPoId) {
    const idx = rows.findIndex((r) => r.id === focusPoId);
    if (idx > 0) rows.unshift(...rows.splice(idx, 1));
  }
  const progress = res.ok ? res.data.progress : new Map();
  const basis = res.ok ? res.data.basis : null;

  // KPI figures — all from the fetched ledger, no estimation.
  const approved = rows.filter((p) => p.status === 'APPROVED' || p.status === 'COMPLETED');
  const approvedUsd = approved.filter((p) => p.currency === 'USD').reduce((a, p) => a.plus(toDecimal(p.totalAmount.toString())), new Decimal(0));
  const approvedNgn = approved.filter((p) => p.currency === 'NGN').reduce((a, p) => a.plus(toDecimal(p.totalAmount.toString())), new Decimal(0));
  const pendingCount = rows.filter((p) => p.status === 'PENDING').length;

  const orderedKg = approved.reduce((a, p) => a.plus(toDecimal(progress.get(p.id)?.orderedKg.toString() ?? '0')), new Decimal(0));
  const dispatchedKg = approved.reduce((a, p) => a.plus(toDecimal(progress.get(p.id)?.dispatchedKg.toString() ?? '0')), new Decimal(0));
  const paidUsd = approved.filter((p) => p.currency === 'USD').reduce((a, p) => a.plus(toDecimal(progress.get(p.id)?.paid.toString() ?? '0')), new Decimal(0));
  const totalUsd = approvedUsd;

  const physicalPct = orderedKg.gt(0) ? dispatchedKg.div(orderedKg).times(100).toNumber() : 0;
  const financialPct = totalUsd.gt(0) ? paidUsd.div(totalUsd).times(100).toNumber() : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="Purchase Orders (Export & Domestic Sales)"
        description="Every sales contract enters PENDING. Only APPROVED POs count toward revenue and receivables; total = qty × unit price + freight in the PO currency."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/sales/approve-po" className="inline-flex h-9 items-center rounded-lg border border-cfo-line bg-white px-3 text-[12px] font-semibold text-cfo-ink">Approval Queue →</Link>
            {canCapture && res.ok && (
              <CreatePoDrawer
                action={createPurchaseOrderAction}
                customers={res.data.customers.map((c) => ({ id: c.id, label: c.companyName ? `${c.companyName} — ${c.buyerName}` : c.buyerName }))}
                products={res.data.products.map((p) => ({
                  ...p,
                  cleanCostPerKg: basis?.products[p.id]?.cleanCostPerKg,
                  closingCleanKg: basis?.products[p.id]?.closingCleanKg,
                }))}
                banks={res.data.banks.map((b) => ({ id: b.id, label: `${b.bankName} (${b.currency}) · ${b.accountNumber}` }))}
                today={today}
                fx={basis && Number(basis.fx) > 0 ? basis.fx : null}
                fxSource={basis?.fxSource ?? 'No FX rate on file'}
              />
            )}
          </div>
        }
      />
      {!res.ok ? (
        <DataUnavailable message="Purchase orders could not be loaded." detail={res.error} />
      ) : (
        <>
          {focusPoId && (
            <div className="rounded-xl border border-cfo-blue/40 bg-cfo-blue-soft px-3 py-2 text-[11.5px] font-semibold text-cfo-ink">
              {rows[0] && rows[0].id === focusPoId
                ? `Showing PO ${rows[0].poNumber} first — it was flagged by a control exception.`
                : 'The purchase order that raised the control exception is not in the current list.'}
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <KpiStatCard
              label="Approved contract value"
              value={moneyUSD(approvedUsd)}
              sub={`${approved.length} approved · ${pendingCount} awaiting authorisation`}
              icon={<BsWallet2 size={16} />}
              tone="info"
              source="purchase_orders.total_amount · USD contracts"
              exact={approvedUsd.toFixed(2)}
            />
            <KpiStatCard
              label="NGN domestic contracts"
              value={moneyNGN(approvedNgn)}
              sub="Approved domestic sales"
              icon={<BsClipboardCheck size={16} />}
              tone={approvedNgn.gt(0) ? 'positive' : 'neutral'}
              source="purchase_orders.total_amount · NGN contracts"
              exact={approvedNgn.toFixed(2)}
            />
            <KpiStatCard
              label="Physically dispatched"
              value={`${physicalPct.toFixed(1)}%`}
              sub={`${kgFormat(dispatchedKg)} of ${kgFormat(orderedKg)} contracted`}
              icon={<BsTruck size={16} />}
              tone={physicalPct >= 99 ? 'positive' : physicalPct >= 50 ? 'warning' : 'negative'}
              source="SUM(dispatches.qty_kg) ÷ SUM(purchase_orders.qty_kg)"
              exact={`${physicalPct.toFixed(4)}%`}
            />
            <KpiStatCard
              label="Financially collected"
              value={`${financialPct.toFixed(1)}%`}
              sub={`${moneyUSD(paidUsd)} of ${moneyUSD(totalUsd)} received`}
              icon={<BsCheckCircle size={16} />}
              tone={financialPct >= 99 ? 'positive' : financialPct >= 50 ? 'warning' : 'negative'}
              source="SUM(customer_payments) ÷ SUM(purchase_orders.total_amount)"
              exact={`${financialPct.toFixed(4)}%`}
            />
          </div>

          <DataTable
            columns={[
              { key: 'po', header: 'PO No.', render: (p) => <span className="font-mono text-[11px] font-semibold">{p.poNumber}</span> },
              { key: 'date', header: 'Date', render: (p) => p.poDate.toLocaleDateString('en-GB') },
              { key: 'customer', header: 'Customer', render: (p) => p.customer.companyName ?? p.customer.buyerName },
              { key: 'product', header: 'Product', render: (p) => `${p.product.legacyCode} · ${p.product.name}` },
              { key: 'qty', header: 'Qty', num: true, render: (p) => kgFormat(p.qtyKg) },
              {
                key: 'progress', header: 'Physical / financial',
                sortValue: (p) => progress.get(p.id)?.financialPct ?? 0,
                render: (p) => {
                  const row = progress.get(p.id);
                  if (!row) return <span className="text-[11px] text-cfo-muted">—</span>;
                  return (
                    <PoProgressBars
                      physical={{ pct: row.physicalPct, done: row.dispatchedKg.toFixed(3), total: row.orderedKg.toFixed(3) }}
                      financial={{ pct: row.financialPct, done: row.paid.toFixed(2), total: row.total.toFixed(2) }}
                      currency={p.currency}
                    />
                  );
                },
              },
              { key: 'unit', header: 'Unit price', num: true, render: (p) => <Money value={p.unitPrice} currency={p.currency} /> },
              { key: 'terms', header: 'Incoterms', render: (p) => <span className="cfo-pill cfo-pill-slate">{p.incoterms}</span> },
              { key: 'total', header: 'Total', num: true, render: (p) => <Money value={p.totalAmount} currency={p.currency} className="font-bold" /> },
              { key: 'pay', header: 'Payment', render: (p) => <Pill status={p.paymentStatus} /> },
              { key: 'fulfil', header: 'Fulfilment', render: (p) => <Pill status={p.fulfillmentStatus} /> },
              { key: 'status', header: 'Status', render: (p) => <Pill status={p.status} /> },
              {
                key: 'actions', header: '', className: 'w-10',
                render: (p) => (
                  <div className="flex items-center justify-end gap-0.5">
                  <DocLink href={`/documents/po-invoice/${p.id}`} label="Open commercial invoice" />
                  <PdfLink href={`/api/pdf/export-dossier/${p.id}?doc=all`} label="Download complete export dossier (4 documents, PDF)" />
                  <RecordActions
                    entity="purchaseOrder"
                    id={p.id}
                    reference={p.poNumber}
                    status={p.status}
                    values={toFormValues('purchaseOrder', p)}
                  />
                  </div>
                ),
              },
            ]}
            rows={rows}
            rowKey={(p) => p.id}
            empty="No purchase orders recorded."
          />

          <p className="px-1 text-[11px] leading-4 text-slate-500">
            Physical % = Σ <b className="font-mono text-[10.5px]">dispatches.qty_kg</b> (CANCELLED waybills excluded) ÷{' '}
            <b className="font-mono text-[10.5px]">purchase_orders.qty_kg</b>. Financial % = Σ{' '}
            <b className="font-mono text-[10.5px]">customer_payments.amount</b> in PO currency ÷{' '}
            <b className="font-mono text-[10.5px]">purchase_orders.total_amount</b>. A bar pair that is far apart is either stock
            shipped but unpaid, or cash received ahead of shipment.
          </p>
        </>
      )}
    </div>
  );
}
