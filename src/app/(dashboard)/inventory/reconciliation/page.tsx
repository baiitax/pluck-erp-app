import type { Metadata } from 'next';
import Link from 'next/link';
import { BsArrowCounterclockwise, BsCheckLg, BsPencilSquare, BsPlusCircle, BsTrash, BsX } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import {
  createStoreCheckAction,
  deleteStoreCheckAction,
  postStoreCheckAction,
  updateStoreCheckAction,
  voidStoreCheckAction,
} from '@/actions/stock-reconciliation';
import { db } from '@/lib/db';
import { runQuery } from '@/lib/data-result';
import { kgFormat, moneyNGN } from '@/lib/money';
import { requireFinanceOrRedirect, sessionCan } from '@/lib/session';
import {
  WASTE_GRADES,
  getStockOnHand,
  wasteGradeLabel,
  type ReconStage,
} from '@/services/stock-reconciliation-engine';

export const metadata: Metadata = { title: 'Stock Reconciliation' };

const STAGES: Array<{ value: ReconStage; label: string; hint: string }> = [
  { value: 'RAW', label: 'Raw material', hint: 'Unprocessed gum received from agents' },
  { value: 'CLEAN', label: 'Clean material', hint: 'Finished clean gum grades' },
  { value: 'WASTE', label: 'Waste / by-product', hint: 'One of the eight by-product grades' },
];

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string }>;
}) {
  const session = await requireFinanceOrRedirect();
  const canCapture = sessionCan(session, 'reconciliation.capture');
  const canApprove = sessionCan(session, 'reconciliation.approve');
  const params = await searchParams;

  const res = await runQuery(async () => {
    const today = new Date(`${todayIso()}T00:00:00.000Z`);
    const [onHand, recs, products] = await Promise.all([
      getStockOnHand(today),
      db.stockReconciliation.findMany({
        orderBy: [{ createdAt: 'desc' }],
        take: 200,
        select: {
          id: true,
          productId: true,
          reconciliationRef: true,
          stage: true,
          wasteGrade: true,
          adjustmentQtyKg: true,
          adjustmentValueNgn: true,
          systemQtyKg: true,
          countedQtyKg: true,
          countDate: true,
          reason: true,
          status: true,
          isOpeningStock: true,
          createdAt: true,
          product: { select: { legacyCode: true, name: true } },
          createdBy: { select: { fullName: true } },
          approvedBy: { select: { fullName: true } },
        },
      }),
      db.product.findMany({
        where: { isActive: true },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, legacyCode: true },
      }),
    ]);
    return { onHand, recs, products };
  }, 'Reconciliation');

  const editing = res.ok && params.edit ? res.data.recs.find((r) => r.id === params.edit && r.status === 'PENDING') ?? null : null;

  // Only cells that carry something, or that a checker would want to see (raw and clean always).
  const visibleCells = res.ok ? res.data.onHand.filter((c) => c.stage !== 'WASTE' || !c.onHandKg.isZero()) : [];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Milling & Warehouse"
        title="Stock Reconciliation"
        description="What the store counts is the truth; the ERP follows it. Nothing is edited or deleted — the difference between the count and the books is posted as a signed adjustment, so purchases, cleaning logs and dispatches stay exactly as they were and every report picks the correction up."
      />

      {!res.ok ? (
        <DataUnavailable message="Reconciliation ledger could not be loaded." detail={res.error} />
      ) : (
        <>
          {canCapture && (
            <Section
              title={editing ? `Edit ${editing.reconciliationRef}` : 'Record a store check'}
              description={
                editing
                  ? 'Only a pending record can be edited. Change the count, the date or the reason — the system quantity and the adjustment are recomputed from the live position.'
                  : 'Enter what the store actually counted. The system quantity is read from the live position as at the count date and snapshotted onto the record, so the variance stays provable later.'
              }
            >
              <FormShell
                action={editing ? updateStoreCheckAction : createStoreCheckAction}
                className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
              >
                {editing && <input type="hidden" name="id" value={editing.id} />}
                <Field label="Product">
                  <Select name="productId" required defaultValue={editing?.productId ?? ''}>
                    <option value="" disabled>
                      Select…
                    </option>
                    {res.data.products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Stage being checked">
                  <Select name="stage" defaultValue={editing?.stage ?? 'RAW'}>
                    {STAGES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="By-product grade" hint="Waste stage only — leave blank for raw or clean">
                  <Select name="wasteGrade" defaultValue={editing?.wasteGrade ?? ''}>
                    <option value="">— not applicable —</option>
                    {WASTE_GRADES.map((g) => (
                      <option key={g} value={g}>
                        {wasteGradeLabel(g)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Counted quantity (kg)" hint="What the store actually has">
                  <TextInput
                    name="countedKg"
                    type="number"
                    step="0.001"
                    min="0"
                    required
                    defaultValue={editing?.countedQtyKg?.toString() ?? ''}
                    placeholder="0.000"
                  />
                </Field>
                <Field label="Count date">
                  <TextInput name="countDate" type="date" required defaultValue={editing?.countDate ? editing.countDate.toISOString().slice(0, 10) : todayIso()} />
                </Field>
                <Field label="Value of the adjustment (NGN)" hint="Optional — valuation is recomputed from the quantity">
                  <TextInput name="adjustmentValueNgn" type="number" step="0.01" min="0" defaultValue={editing?.adjustmentValueNgn?.toString() ?? ''} />
                </Field>
                <Field label="Why does the store differ?">
                  <TextArea name="reason" required defaultValue={editing?.reason ?? ''} placeholder="e.g. Re-weighed at the bin — 335 kg of dust recovered" />
                </Field>
                <div className="flex items-end gap-2">
                  <SubmitButton>
                    {editing ? <BsArrowCounterclockwise size={13} aria-hidden /> : <BsPlusCircle size={13} aria-hidden />}
                    {editing ? 'Save changes' : 'Capture check'}
                  </SubmitButton>
                  {editing && (
                    <Link href="/inventory/reconciliation" className="text-[12px] font-semibold text-cfo-muted hover:underline">
                      Cancel
                    </Link>
                  )}
                </div>
              </FormShell>
            </Section>
          )}

          <Section
            title="What the ERP holds today"
            description="The balance each store check is measured against. Posting a reconciliation adds or removes the difference — the stock position, valuation, costing, dashboards and every report move with it."
          >
            <DataTable
              columns={[
                { key: 'product', header: 'Product', render: (c) => <span className="font-semibold text-cfo-ink">{c.productName}</span> },
                { key: 'code', header: 'Legacy code', render: (c) => <span className="font-mono text-[10.5px] text-cfo-muted">{c.legacyCode}</span> },
                { key: 'stage', header: 'Stage', render: (c) => <span className={`cfo-pill ${c.stage === 'RAW' ? 'cfo-pill-blue' : c.stage === 'CLEAN' ? 'cfo-pill-green' : 'cfo-pill-slate'}`}>{c.stage}</span> },
                { key: 'grade', header: 'Grade', render: (c) => (c.wasteGrade ? wasteGradeLabel(c.wasteGrade) : '—') },
                {
                  key: 'onhand',
                  header: 'On hand (kg)',
                  num: true,
                  render: (c) => (
                    <span className={`font-bold tabular-nums ${c.onHandKg.lt(0) ? 'text-cfo-red' : 'text-cfo-ink'}`}>
                      {kgFormat(c.onHandKg.toFixed(3))}
                    </span>
                  ),
                },
              ]}
              rows={visibleCells}
              rowKey={(c) => c.key}
              empty="No stock cells returned."
            />
          </Section>

          <Section
            title="Reconciliation register"
            description="Every store check, what the books said, what the store counted and the adjustment between them. Posting applies it; voiding withdraws it and leaves the reason on the record. A posted record can be voided but never deleted."
          >
            <DataTable
              columns={[
                {
                  key: 'ref',
                  header: 'Ref',
                  render: (r) => (
                    <span className="block whitespace-nowrap font-mono text-[11px] font-semibold">{r.reconciliationRef}</span>
                  ),
                },
                {
                  key: 'date',
                  header: 'Count date',
                  render: (r) => (
                    <span className="whitespace-nowrap text-[11px]">
                      {(r.countDate ?? r.createdAt).toLocaleDateString('en-GB')}
                    </span>
                  ),
                },
                {
                  key: 'product',
                  header: 'Product · stage',
                  render: (r) => (
                    <>
                      <span className="block whitespace-nowrap font-semibold text-cfo-ink">{r.product.name}</span>
                      <span className="block whitespace-nowrap text-[10.5px] text-cfo-muted">
                        {r.stage}
                        {r.wasteGrade ? ` · ${wasteGradeLabel(r.wasteGrade)}` : ''}
                      </span>
                    </>
                  ),
                },
                {
                  key: 'qty',
                  header: 'System → counted (kg)',
                  num: true,
                  render: (r) => (
                    <span className="whitespace-nowrap tabular-nums">
                      {r.systemQtyKg ? kgFormat(r.systemQtyKg.toFixed(3)) : '—'}
                      <span className="text-cfo-muted"> → </span>
                      {r.countedQtyKg ? kgFormat(r.countedQtyKg.toFixed(3)) : '—'}
                    </span>
                  ),
                },
                {
                  key: 'adj',
                  header: 'Adjustment kg',
                  num: true,
                  render: (r) => (
                    <span
                      className={`whitespace-nowrap font-bold tabular-nums ${r.adjustmentQtyKg.lt(0) ? 'cfo-variance-neg' : r.adjustmentQtyKg.gt(0) ? 'cfo-variance-pos' : 'text-cfo-muted'}`}
                    >
                      {r.adjustmentQtyKg.gt(0) ? '+' : ''}
                      {kgFormat(r.adjustmentQtyKg.toFixed(3))}
                      {r.adjustmentValueNgn && (
                        <span className="mt-0.5 block text-[10px] font-normal text-cfo-muted">{moneyNGN(r.adjustmentValueNgn)}</span>
                      )}
                    </span>
                  ),
                },
                {
                  key: 'reason',
                  header: 'Reason',
                  render: (r) => (
                    <span
                      className="block max-w-[260px] truncate text-[11px] text-cfo-muted"
                      title={`${r.reason}\n\nCaptured: ${r.createdBy.fullName}${r.approvedBy ? ` · Approved: ${r.approvedBy.fullName}` : ''}`}
                    >
                      {r.reason}
                    </span>
                  ),
                },
                {
                  key: 'status',
                  header: 'Status',
                  render: (r) => (
                    <>
                      <Pill status={r.status} />
                      <span className="mt-0.5 block whitespace-nowrap text-[10px] text-cfo-muted">{r.createdBy.fullName}</span>
                    </>
                  ),
                },
                {
                  key: 'actions',
                  header: '',
                  render: (r) =>
                    !canApprove ? null : (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {r.status === 'PENDING' && (
                          <>
                            <form action={postStoreCheckAction}>
                              <input type="hidden" name="id" value={r.id} />
                              <button type="submit" className="inline-flex items-center gap-1 rounded-lg bg-cfo-green px-2.5 py-1.5 text-[11px] font-bold text-white">
                                <BsCheckLg size={11} aria-hidden /> Post
                              </button>
                            </form>
                            {canCapture && (
                              <Link
                                href={`/inventory/reconciliation?edit=${r.id}`}
                                className="inline-flex items-center gap-1 rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11px] font-bold text-cfo-ink"
                              >
                                <BsPencilSquare size={11} aria-hidden /> Edit
                              </Link>
                            )}
                          </>
                        )}
                        {(r.status === 'PENDING' || r.status === 'POSTED') && (
                          <form action={voidStoreCheckAction}>
                            <input type="hidden" name="id" value={r.id} />
                            <input type="hidden" name="note" value="withdrawn from the reconciliation register" />
                            <button type="submit" className="inline-flex items-center gap-1 rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11px] font-bold text-cfo-orange">
                              <BsX size={13} aria-hidden /> Void
                            </button>
                          </form>
                        )}
                        {(r.status === 'PENDING' || r.status === 'REJECTED') && (
                          <form action={deleteStoreCheckAction}>
                            <input type="hidden" name="id" value={r.id} />
                            <button type="submit" className="inline-flex items-center gap-1 rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11px] font-bold text-cfo-red">
                              <BsTrash size={11} aria-hidden /> Delete
                            </button>
                          </form>
                        )}
                      </div>
                    ),
                },
              ]}
              rows={res.data.recs}
              rowKey={(r) => r.id}
              empty="No store checks recorded yet."
            />
          </Section>
        </>
      )}
    </div>
  );
}
