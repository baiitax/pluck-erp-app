import type { Metadata } from 'next';

import DataTable from '@/components/ui/DataTable';
import RecordActions from '@/components/ui/RecordActions';
import { toFormValues } from '@/lib/crud/spec';
import DataUnavailable from '@/components/ui/DataUnavailable';
import KpiStatCard from '@/components/ui/KpiStatCard';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import SupplierAdvanceDrawer from '@/components/procurement/SupplierAdvanceDrawer';
import { createSupplierAdvanceAction } from '@/actions/procurement';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { moneyCompact, sumDecimals, toDecimal } from '@/lib/money';
import { signedAdvance } from '@/services/supplier-ledger-engine';

export const metadata: Metadata = { title: 'Supplier Advances' };

async function getPageData() {
  const [advances, suppliers, products, banks, ledger] = await Promise.all([
    db.supplierAdvance.findMany({
      orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }],
      take: 200,
      select: {
        id: true, transactionRef: true, entryType: true, amountNgn: true, transactionDate: true, description: true,
        supplier: { select: { id: true, name: true } }, product: { select: { name: true } },
        bankAccount: { select: { bankName: true, accountNumber: true } },
        recordedBy: { select: { fullName: true } },
      },
    }),
    db.supplier.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true } }),
    db.bankAccount.findMany({ where: { isActive: true, currency: 'NGN' }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, accountNumber: true } }),
    // The KPI totals are LEDGER totals — they must come from an aggregate over
    // every row, not from summing the 200 rows the table happens to show.
    db.supplierAdvance.groupBy({ by: ['entryType'], _sum: { amountNgn: true }, _count: { _all: true } }),
  ]);
  return { advances, suppliers, products, banks, ledger };
}

export default async function SupplierAdvancesPage() {
  await requirePermissionOrRedirect('advances.read');
  const res = await runQuery(getPageData, 'SupplierAdvances');
  // Ledger totals come from the GROUP BY over every row, not from the 200 rows
  // the table shows, and every type is signed by the SAME rule the supplier
  // ledger page uses (`signedAdvance`): a REFUND is stored positive and moves
  // cash back, so it must reduce the prepaid asset — adding it would inflate
  // the asset by twice the refund.
  const ledgerRows = res.ok ? res.data.ledger : [];
  const signedByType = (type: 'DISBURSEMENT' | 'REFUND' | 'ADJUSTMENT') =>
    sumDecimals(
      ledgerRows
        .filter((r) => r.entryType === type)
        .map((r) => signedAdvance({ entryType: type, amountNgn: toDecimal(r._sum.amountNgn ?? 0).toFixed(2) })),
    );
  const disbursed = signedByType('DISBURSEMENT');
  const refunds = signedByType('REFUND');
  const adjustments = signedByType('ADJUSTMENT');
  const netAdvance = disbursed.plus(refunds).plus(adjustments);
  const totalEntries = ledgerRows.reduce((n, r) => n + (r._count?._all ?? 0), 0);
  const today = new Date().toISOString().slice(0, 10);
  const session = await requirePermissionOrRedirect('advances.read');
  const canCapture = sessionCan(session, 'advances.capture');

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumb={['Procurement & suppliers', 'Supplier advances']}
        title="Supplier Advances (Prepaid Inventory Asset)"
        description="Cash disbursed to buying agents before goods arrive. DISBURSEMENT increases the advance asset; REFUND reduces it and may be negative when the agent returns cash; ADJUSTMENT corrects either way."
        primaryAction={res.ok && canCapture ? (
          <SupplierAdvanceDrawer
            action={createSupplierAdvanceAction}
            today={today}
            suppliers={res.data.suppliers}
            products={res.data.products}
            banks={res.data.banks}
          />
        ) : undefined}
      />
      {!res.ok ? (
        <DataUnavailable message="Supplier advances could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiStatCard
              label="Entries on file"
              value={totalEntries.toLocaleString('en-GB')}
              sub={`${res.data.advances.length} shown below · most recent first`}
              tone="info"
              source="COUNT(supplier_advances)"
            />
            <KpiStatCard
              label="Prepaid asset (net)"
              value={moneyCompact(netAdvance, 'NGN')}
              sub="Signed sum of every advance entry in the ledger"
              tone={netAdvance.gte(0) ? 'positive' : 'negative'}
              source="SUM(supplier_advances.amount_ngn)"
              exact={netAdvance.toFixed(2)}
            />
            <KpiStatCard
              label="Disbursed cash"
              value={moneyCompact(disbursed, 'NGN')}
              sub="Advances paid to agents · entry_type = DISBURSEMENT"
              tone="warning"
              source="SUM(amount_ngn) WHERE entry_type = DISBURSEMENT"
              exact={disbursed.toFixed(2)}
            />
            <KpiStatCard
              label="Returned by agents"
              value={moneyCompact(refunds.abs(), 'NGN')}
              sub="Refunds and reversals · entry_type = REFUND"
              tone="positive"
              source="SUM(amount_ngn) WHERE entry_type = REFUND"
              exact={refunds.abs().toFixed(2)}
            />
          </div>

          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (a) => <span className="font-mono text-[11px] font-semibold">{a.transactionRef}</span> },
              { key: 'date', header: 'Date', render: (a) => a.transactionDate.toLocaleDateString('en-GB') },
              { key: 'supplier', header: 'Supplier', render: (a) => a.supplier.name },
              { key: 'type', header: 'Entry type', render: (a) => <Pill status={a.entryType === 'DISBURSEMENT' ? 'SUBMITTED' : a.entryType === 'REFUND' ? 'OPEN' : 'PENDING'} /> },
              { key: 'amount', header: 'Amount', num: true, render: (a) => <Money value={a.amountNgn} currency="NGN" className="font-bold" /> },
              { key: 'product', header: 'Product', render: (a) => a.product?.name ?? '—' },
              { key: 'bank', header: 'Bank', render: (a) => a.bankAccount ? `${a.bankAccount.bankName}` : '—' },
              { key: 'desc', header: 'Description', render: (a) => <span className="block max-w-[240px] truncate text-[11px] text-cfo-muted">{a.description ?? '—'}</span> },
              { key: 'by', header: 'Recorded by', render: (a) => a.recordedBy.fullName },
              { key: 'actions', header: '', className: 'w-10', render: (a) => (
                <RecordActions
                  entity="supplierAdvance"
                  id={a.id}
                  reference={a.transactionRef}
                  status="POSTED"
                  values={toFormValues('supplierAdvance', a)}
                />
              ) },
            ]}
            rows={res.data.advances}
            rowKey={(a) => a.id}
            empty="No supplier advances recorded."
          />

        </>
      )}
    </div>
  );
}
