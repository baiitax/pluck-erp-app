import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import DecisionForm from '@/components/forms/DecisionForm';
import { createStockCountAction, verifyStockCountAction } from '@/actions/factory';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { operationsBalanceVisibility } from '@/services/operations-blind-count';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { WASTE_GRADES } from '@/services/stock-reconciliation-engine';
import { kgFormat } from '@/lib/money';

export const metadata: Metadata = { title: 'Stock Counts' };

const SECTIONS = ['KANO_MAIN', 'KANO_MILLING', 'LAGOS_PORT', 'TRANSIT', 'OTHER'] as const;

export default async function StockCountsPage() {
  const session = await requirePermissionOrRedirect('reconciliation.read');
  const canCapture = sessionCan(session, 'stock.capture');
  const canVerify = sessionCan(session, 'stock.approve');

  // BLIND COUNT — a STATE, not a role.
  //
  // This page used `session.role === 'OPERATIONS_STAFF'` as its blind flag,
  // which is a property of the person, not of the count. A blind count is only
  // blind while an unfinished count exists. On a day with no open count the
  // floor staff need the running balance to do their work; on a day WITH an
  // open count the system figure and the variance must not be shown at all.
  // The other two count surfaces (`/dashboard/stock`, `/inventory/reconciliation`)
  // already used the shared, fail-closed check; this one did not, so the same
  // role saw a hidden balance on one page and the system kg + variance on
  // another. `unavailable` — the check could not be established — is treated
  // exactly like `blind`.
  const visibility = await operationsBalanceVisibility(session.role);
  const balancesHidden = visibility !== 'visible';

  const res = await runQuery(async () => {
    const [counts, products] = await Promise.all([
      db.stockCount.findMany({
        orderBy: [{ countDate: 'desc' }, { createdAt: 'desc' }],
        take: 150,
        select: {
          id: true, countRef: true, stage: true, countDate: true, warehouseSection: true, counterName: true,
          systemQtyKg: true, countedQtyKg: true, varianceKg: true, status: true, countedById: true, notes: true,
          product: { select: { legacyCode: true, name: true } },
          countedBy: { select: { fullName: true } },
          reconciliation: { select: { id: true, status: true } },
        },
      }),
      db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true } }),
    ]);
    return { counts, products };
  }, 'StockCounts');
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Milling & Warehouse"
        title="Physical Stock Counts"
        description="A count only feeds reconciliation once VERIFIED. Variance is the quantity counted in the store minus the balance the stock ledger holds for that product, stage and grade at the count date — the ledger figure is read by the system, not typed. The system figure and variance stay hidden from the floor counter."
      />
      {!res.ok ? (
        <DataUnavailable message="Stock counts could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (c) => <span className="font-mono text-[11px] font-semibold">{c.countRef}</span> },
              { key: 'date', header: 'Count date', render: (c) => c.countDate.toLocaleDateString('en-GB') },
              { key: 'product', header: 'Product', render: (c) => `${c.product.legacyCode} · ${c.product.name}` },
              { key: 'stage', header: 'Stage', render: (c) => <span className="cfo-pill cfo-pill-slate">{c.stage}</span> },
              { key: 'section', header: 'Warehouse', render: (c) => c.warehouseSection.replaceAll('_', ' ') },
              { key: 'system', header: 'System kg', num: true, render: (c) => balancesHidden || !['SUBMITTED', 'VERIFIED', 'APPROVED'].includes(c.status) ? '—' : kgFormat(c.systemQtyKg) },
              { key: 'counted', header: 'Counted kg', num: true, render: (c) => kgFormat(c.countedQtyKg) },
              { key: 'var', header: 'Variance kg', num: true, render: (c) => balancesHidden || !['SUBMITTED', 'VERIFIED', 'APPROVED'].includes(c.status) ? '—' : <span className={c.varianceKg.lt(0) ? 'cfo-variance-neg font-semibold' : c.varianceKg.gt(0) ? 'cfo-variance-pos font-semibold' : ''}>{kgFormat(c.varianceKg)}</span> },
              { key: 'status', header: 'Status', render: (c) => <Pill status={c.status} /> },
              { key: 'rec', header: 'Reconciliation', render: (c) => c.reconciliation ? <Pill status={c.reconciliation.status} /> : '—' },
              { key: 'action', header: '', render: (c) => c.status === 'SUBMITTED' && canVerify
                ? <DecisionForm action={verifyStockCountAction} id={c.id} name="action" approveValue="VERIFY" approveLabel="Verify" selfCaptured={c.countedById === session.userId} />
                : null },
            ]}
            rows={res.data.counts}
            rowKey={(c) => c.id}
            empty="No stock counts recorded."
          />

          {canCapture && (
            <Section
              title="Record Physical Count"
              description="Enter only what you counted off the store floor. The system quantity is read from the stock ledger at the count date when the count is saved — you do not enter it."
            >
              <FormShell action={createStockCountAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Product">
                  <Select name="productId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}</Select>
                </Field>
                <Field label="Stage">
                  <Select name="stage" defaultValue="RAW"><option value="RAW">Raw</option><option value="CLEAN">Clean</option><option value="WASTE">Waste</option></Select>
                </Field>
                <Field label="By-product grade" hint="Waste counts only — the balance is held per grade">
                  <Select name="wasteGrade" defaultValue="">
                    <option value="">Not a waste count</option>
                    {WASTE_GRADES.map((g) => <option key={g} value={g}>{g.replaceAll('_', ' ')}</option>)}
                  </Select>
                </Field>
                <Field label="Count date"><TextInput name="countDate" type="date" defaultValue={today} required /></Field>
                <Field label="Warehouse section">
                  <Select name="warehouseSection" defaultValue="KANO_MAIN">{SECTIONS.map((s) => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Counter name"><TextInput name="counterName" required placeholder="Staff who physically counted" /></Field>
                <Field label="Counted qty (kg)" hint="What is on the floor, weighed">
                  <TextInput name="countedQtyKg" type="number" step="0.001" min="0" required />
                </Field>
                <Field label="Notes"><TextArea name="notes" placeholder="Bags, condition, anything the variance will not show" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Record Count</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
