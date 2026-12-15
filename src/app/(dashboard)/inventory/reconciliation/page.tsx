import type { Metadata } from 'next';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import DecisionForm from '@/components/forms/DecisionForm';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createReconciliationAction, postReconciliationAction } from '@/actions/factory';
import { requireFinanceOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat, moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Stock Reconciliation' };

export default async function ReconciliationPage() {
  const session = await requireFinanceOrRedirect();
  const canCapture = sessionCan(session, 'reconciliation.capture');
  const canApprove = sessionCan(session, 'reconciliation.approve');

  const res = await runQuery(async () => {
    const [recs, verifiedCounts] = await Promise.all([
      db.stockReconciliation.findMany({
        orderBy: [{ createdAt: 'desc' }],
        take: 150,
        select: {
          id: true, reconciliationRef: true, stage: true, adjustmentQtyKg: true, adjustmentValueNgn: true, reason: true, status: true, isOpeningStock: true, createdAt: true,
          product: { select: { legacyCode: true, name: true } },
          stockCount: { select: { countRef: true, countDate: true } },
          createdBy: { select: { fullName: true } },
          approvedBy: { select: { fullName: true } },
        },
      }),
      db.stockCount.findMany({
        where: { status: 'VERIFIED', reconciliation: null },
        orderBy: { countDate: 'desc' },
        select: { id: true, countRef: true, countDate: true, stage: true, varianceKg: true, product: { select: { legacyCode: true, name: true } } },
      }),
    ]);
    return { recs, verifiedCounts: verifiedCounts.filter((c) => c.varianceKg.abs().gt(0)) };
  }, 'Reconciliation');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Milling & Warehouse"
        title="Stock Reconciliation"
        description="Verified physical counts with a non-zero variance are reconciled here. Posted reconciliation records are the source of signed inventory adjustments."
      />
      {!res.ok ? (
        <DataUnavailable message="Reconciliation ledger could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (r) => <span className="font-mono text-[11px] font-semibold">{r.reconciliationRef}</span> },
              { key: 'count', header: 'Stock count', render: (r) => r.stockCount ? <>{r.stockCount.countRef}<span className="block text-[10.5px] text-cfo-muted">{r.stockCount.countDate.toLocaleDateString('en-GB')}</span></> : <span className="cfo-pill cfo-pill-blue">{r.isOpeningStock ? 'Opening stock' : 'No count'}</span> },
              { key: 'product', header: 'Product', render: (r) => `${r.product.legacyCode} · ${r.product.name}` },
              { key: 'stage', header: 'Stage', render: (r) => <span className="cfo-pill cfo-pill-slate">{r.stage}</span> },
              { key: 'adj', header: 'Adjustment kg', num: true, render: (r) => <span className={r.adjustmentQtyKg.lt(0) ? 'cfo-variance-neg font-semibold' : 'cfo-variance-pos font-semibold'}>{kgFormat(r.adjustmentQtyKg)}</span> },
              { key: 'val', header: 'Value', num: true, render: (r) => r.adjustmentValueNgn ? moneyNGN(r.adjustmentValueNgn) : '—' },
              { key: 'reason', header: 'Reason', render: (r) => <span className="block max-w-[220px] truncate text-[11px] text-cfo-muted">{r.reason}</span> },
              { key: 'status', header: 'Status', render: (r) => <Pill status={r.status} /> },
              { key: 'action', header: '', render: (r) => r.status === 'PENDING' && canApprove ? <DecisionForm action={postReconciliationAction} id={r.id} approveValue="POSTED" approveLabel="Post" rejectValue="REJECTED" rejectLabel="Reject" /> : null },
            ]}
            rows={res.data.recs}
            rowKey={(r) => r.id}
            empty="No reconciliations recorded."
          />

          {canCapture && (
            <Section title="Create Reconciliation from Verified Count" description="Only VERIFIED counts with a non-zero variance appear in the selector.">
              {res.data.verifiedCounts.length === 0 ? (
                <p className="text-[12px] text-cfo-muted">No verified counts with a variance are awaiting reconciliation.</p>
              ) : (
                <FormShell action={createReconciliationAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Field label="Verified stock count">
                    <Select name="stockCountId" required defaultValue="">
                      <option value="" disabled>Select count…</option>
                      {res.data.verifiedCounts.map((c) => (
                        <option key={c.id} value={c.id}>{c.countRef} · {c.product.legacyCode} · {c.stage} · variance {kgFormat(c.varianceKg)}</option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Adjustment value (NGN)" hint="Optional carrying value of the adjustment">
                    <TextInput name="adjustmentValueNgn" type="number" step="0.01" min="0" />
                  </Field>
                  <Field label="Reason" hint="Minimum 4 characters — auditable explanation">
                    <TextArea name="reason" required placeholder="e.g. Moisture loss confirmed by re-weighing" />
                  </Field>
                  <div className="flex items-end"><SubmitButton>Create Reconciliation</SubmitButton></div>
                </FormShell>
              )}
            </Section>
          )}
        </>
      )}
    </div>
  );
}
