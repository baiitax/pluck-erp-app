import type { Metadata } from 'next';
import Link from 'next/link';

import DataTable from '@/components/ui/DataTable';
import RecordActions from '@/components/ui/RecordActions';
import DocLink from '@/components/ui/DocLink';
import { toFormValues } from '@/lib/crud/spec';
import DataUnavailable from '@/components/ui/DataUnavailable';
import EmptyState from '@/components/ui/EmptyState';
import KpiStatCard from '@/components/ui/KpiStatCard';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import StockPurchaseDrawer from '@/components/procurement/StockPurchaseDrawer';
import { createStockPurchaseAction } from '@/actions/procurement';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { getRawAvcoByProduct } from '@/lib/queries/inventory';
import { kgFormat, moneyCompact, sumDecimals, toDecimal } from '@/lib/money';

export const metadata: Metadata = { title: 'Stock Purchases' };

async function getPageData() {
  // AVCO basis covers every approved purchase and the opening layer to date, so
  // the drawer's variance badge and the approval cards agree to the kobo.
  const avcoTo = new Date();
  avcoTo.setUTCDate(avcoTo.getUTCDate() + 1);
  const [purchases, suppliers, products, avco] = await Promise.all([
    db.stockPurchase.findMany({
      orderBy: [{ purchaseDate: 'desc' }, { createdAt: 'desc' }],
      take: 200,
      select: {
        id: true, stockRef: true, qtyKg: true, bagsCount: true, unitCostNgn: true, totalNgn: true, purchaseDate: true, status: true, isOpeningStock: true, notes: true,
        supplier: { select: { id: true, name: true } }, product: { select: { id: true, legacyCode: true, name: true } },
      },
    }),
    db.supplier.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true, grade: true } }),
    getRawAvcoByProduct(new Date('2020-01-01T00:00:00Z'), avcoTo),
  ]);
  return { purchases, suppliers, products, avco };
}

export default async function StockPurchasesPage() {
  const session = await requirePermissionOrRedirect('stock.read');
  const res = await runQuery(getPageData, 'StockPurchases');
  const today = new Date().toISOString().slice(0, 10);
  const canCapture = sessionCan(session, 'stock.capture');

  const avcoByProduct = new Map((res.ok ? res.data.avco : []).map((row) => [row.productId, row.avcoPerKg.toString()]));
  const pending = res.ok ? res.data.purchases.filter((p) => p.status === 'PENDING') : [];
  // Decimal sum — a money total built from JS floats can drift a kobo from the
  // per-row figures printed beside it.
  const approvedValue = res.ok
    ? sumDecimals(res.data.purchases.filter((p) => p.status === 'APPROVED').map((p) => p.totalNgn))
    : toDecimal(0);

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumb={['Procurement & suppliers', 'Stock purchases']}
        title="Stock Purchases (Raw Gum Intake)"
        description="Every raw delivery is recorded PENDING and only enters RAW inventory once approved. Approval is the only event that moves stock and creates the supplier trade-creditor position."
        secondaryAction={<Link href="/procurement/stock-purchases/approve" className="inline-flex h-9 items-center rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 transition-colors duration-150 hover:bg-slate-50">Approval queue →</Link>}
        primaryAction={res.ok && canCapture ? (
          <StockPurchaseDrawer
            action={createStockPurchaseAction}
            today={today}
            suppliers={res.data.suppliers}
            products={res.data.products.map((p) => ({ id: p.id, legacyCode: p.legacyCode, name: p.name, avcoPerKg: avcoByProduct.get(p.id) ?? '0' }))}
          />
        ) : undefined}
      />

      {!res.ok ? (
        <DataUnavailable message="Stock purchases could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiStatCard label="Deliveries on file" value={String(res.data.purchases.length)} sub="Most recent 200 records" tone="info" source="stock_purchases" />
            <KpiStatCard label="Awaiting approval" value={String(pending.length)} sub="Nothing enters RAW until signed" tone={pending.length > 0 ? 'warning' : 'positive'} source="status = PENDING" />
            <KpiStatCard label="Approved intake value" value={moneyCompact(approvedValue, 'NGN')} sub="Sum of approved deliveries on file" tone="positive" source="stock_purchases.total_ngn" />
            <KpiStatCard label="Approved raw tonnage" value={kgFormat(res.data.purchases.filter((p) => p.status === 'APPROVED').reduce((sum, p) => sum + toDecimal(p.qtyKg.toString()).toNumber(), 0))} sub="Canonical KG" tone="neutral" source="stock_purchases.qty_kg" />
          </div>

          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (p) => <span className="font-mono text-[11px] font-semibold">{p.stockRef}</span> },
              { key: 'date', header: 'Date', render: (p) => p.purchaseDate.toLocaleDateString('en-GB') },
              { key: 'supplier', header: 'Supplier', render: (p) => p.supplier?.name ?? '—' },
              { key: 'product', header: 'Product', render: (p) => `${p.product.legacyCode} · ${p.product.name}` },
              { key: 'qty', header: 'Qty', num: true, render: (p) => kgFormat(p.qtyKg) },
              { key: 'bags', header: 'Bags', num: true, render: (p) => p.bagsCount ?? '—' },
              { key: 'unit', header: 'Unit cost', num: true, render: (p) => <Money value={p.unitCostNgn} currency="NGN" /> },
              { key: 'total', header: 'Total', num: true, render: (p) => <Money value={p.totalNgn} currency="NGN" className="font-bold" /> },
              { key: 'status', header: 'Status', render: (p) => <Pill status={p.status} /> },
              { key: 'actions', header: '', className: 'w-10', render: (p) => (
                <div className="flex items-center justify-end gap-0.5">
                  <DocLink href={`/documents/grn/${p.id}`} label="Open goods received note" />
                  <RecordActions
                    entity="stockPurchase"
                    id={p.id}
                    reference={p.stockRef}
                    status={p.status}
                    values={toFormValues('stockPurchase', p)}
                  />
                </div>
              ) },
            ]}
            rows={res.data.purchases}
            rowKey={(p) => p.id}
            empty="No stock purchases recorded yet."
          />

          {res.data.purchases.length === 0 && canCapture && (
            <EmptyState
              title="No raw deliveries on file"
              description="A delivery is recorded here first and only enters RAW inventory when an approver signs it off."
              actionLabel="Record the first delivery"
              actionHref="/procurement/stock-purchases"
            />
          )}
        </>
      )}
    </div>
  );
}
