import type { Metadata } from 'next';
import Link from 'next/link';
import { BsArrowCounterclockwise, BsCheckLg, BsPencilSquare, BsPlusCircle, BsShieldLock, BsTrash, BsX } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import FormShell from '@/components/forms/FormShell';
import SecureOverrideForm from '@/components/forms/SecureOverrideForm';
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
import { kgFormat } from '@/lib/money';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { operationsBalanceVisibility } from '@/services/operations-blind-count';
import { WASTE_GRADES, getStockOnHand, wasteGradeLabel, type ReconStage } from '@/services/stock-reconciliation-engine';

export const metadata: Metadata = { title: 'Stock Reconciliation' };

const STAGES: Array<{ value: ReconStage; label: string }> = [
  { value: 'RAW', label: 'Raw material' },
  { value: 'CLEAN', label: 'Clean material' },
  { value: 'WASTE', label: 'Waste / by-product' },
];

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string; ref?: string }>;
}) {
  // The register is readable by every role the blueprint grants
  // `reconciliation.read` (all four). Capture and approval stay gated below on
  // their own permissions, so a read-only reader sees the history and no form.
  const session = await requirePermissionOrRedirect('reconciliation.read');
  const canCapture = sessionCan(session, 'reconciliation.capture');
  const canApprove = sessionCan(session, 'reconciliation.approve');
  // A floor reader must not learn the book balance while a physical count is
  // open — this page prints the on-hand figure and every system→counted
  // adjustment, which is exactly what the blind count withholds. Same service
  // and same fail-closed notice as /dashboard/stock.
  const visibility = await operationsBalanceVisibility(session.role);
  if (visibility !== 'visible') {
    return (
      <div className="space-y-5">
        <PageHeader
          eyebrow="Milling & Warehouse"
          title="Stock Reconciliation"
          description="The store counts, the ERP follows. Nothing is edited — the difference is posted as a signed adjustment, so the original records stay intact and every report picks the correction up."
        />
        <section className="rounded-xl border border-amber-300 bg-amber-50 p-6 text-slate-900" role="status">
          <h2 className="text-xl font-bold">{visibility === 'blind' ? 'Blind Count Active' : 'Stock visibility unavailable'}</h2>
          <p className="mt-2">{visibility === 'blind'
            ? 'The reconciliation register is hidden while a physical count is open. Contact your supervisor when the count is complete.'
            : 'The count status could not be checked. The reconciliation register is withheld until it can be verified.'}</p>
        </section>
      </div>
    );
  }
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
          systemQtyKg: true,
          countedQtyKg: true,
          countDate: true,
          reason: true,
          status: true,
          createdById: true,
          createdAt: true,
          product: { select: { name: true } },
          createdBy: { select: { fullName: true } },
          approvedBy: { select: { fullName: true } },
        },
      }),
      db.product.findMany({
        where: { isActive: true },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      }),
    ]);
    return { onHand, recs, products };
  }, 'Reconciliation');

  const editing = res.ok && params.edit ? res.data.recs.find((r) => r.id === params.edit && r.status === 'PENDING') ?? null : null;
  // A Control Center exception deep-links here with `?ref=<reconciliation_ref>`.
  // Pin that row to the top so the reader lands on the posting that raised it.
  const focusRef = params.ref ?? null;
  const recRows = res.ok && focusRef
    ? [...res.data.recs].sort((a, b) => (a.reconciliationRef === focusRef ? -1 : b.reconciliationRef === focusRef ? 1 : 0))
    : res.ok ? res.data.recs : [];
  const visibleCells = res.ok ? res.data.onHand.filter((c) => c.stage !== 'WASTE' || !c.onHandKg.isZero()) : [];
  const pendingCount = res.ok ? res.data.recs.filter((r) => r.status === 'PENDING').length : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Milling & Warehouse"
        title="Stock Reconciliation"
        description="The store counts, the ERP follows. Nothing is edited — the difference is posted as a signed adjustment, so the original records stay intact and every report picks the correction up."
      />

      {!res.ok ? (
        <DataUnavailable message="Reconciliation ledger could not be loaded." detail={res.error} />
      ) : (
        <>
          {/* How it works, in three steps */}
          <ol className="grid grid-cols-1 gap-2 rounded-2xl bg-white p-3 ring-1 ring-slate-900/[0.04] sm:grid-cols-3">
            {[
              ['1 · Count', 'Weigh the store. The ERP figure is shown on this page.'],
              ['2 · Capture', 'Enter what was counted and why it differs. Nothing moves yet.'],
              ['3 · Authorise', 'A second person re-enters their password to post it.'],
            ].map(([step, note]) => (
              <li key={step} className="rounded-xl bg-cfo-surface-2 px-3 py-2">
                <span className="block text-[11px] font-bold uppercase tracking-wide text-cfo-ink">{step}</span>
                <span className="mt-0.5 block text-[11px] leading-snug text-cfo-muted">{note}</span>
              </li>
            ))}
          </ol>

          {canCapture && (
            <Section
              title={editing ? `Edit ${editing.reconciliationRef}` : 'Record a store check'}
              description={
                editing
                  ? 'Only a pending check can be edited. The system quantity and the adjustment are recomputed from the live position.'
                  : 'Enter what the store actually counted. The system quantity is read from live stock at the count date and snapshotted onto the record.'
              }
            >
              <FormShell
                action={editing ? updateStoreCheckAction : createStoreCheckAction}
                className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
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
                <Field label="Stage">
                  <Select name="stage" defaultValue={editing?.stage ?? 'RAW'}>
                    {STAGES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="By-product grade" hint="Waste only — leave blank otherwise">
                  <Select name="wasteGrade" defaultValue={editing?.wasteGrade ?? ''}>
                    <option value="">— not applicable —</option>
                    {WASTE_GRADES.map((g) => (
                      <option key={g} value={g}>
                        {wasteGradeLabel(g)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Counted quantity (kg)" hint="What the store actually holds">
                  <TextInput name="countedKg" type="number" step="0.001" min="0" required defaultValue={editing?.countedQtyKg?.toString() ?? ''} placeholder="0.000" />
                </Field>
                <Field label="Count date">
                  <TextInput name="countDate" type="date" required defaultValue={editing?.countDate ? editing.countDate.toISOString().slice(0, 10) : todayIso()} />
                </Field>
                <Field label="Why does the store differ?">
                  <TextArea name="reason" required defaultValue={editing?.reason ?? ''} placeholder="e.g. Re-weighed at bin 4 — 53 kg of dust recovered" />
                </Field>
                <div className="flex items-end gap-3">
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

          <Section title="Warehouse balances" description="What the ERP holds today — the figure each check is measured against.">
            <DataTable
              columns={[
                { key: 'product', header: 'Product', render: (c) => <span className="font-semibold text-cfo-ink">{c.productName}</span> },
                { key: 'stage', header: 'Stage', render: (c) => <span className={`cfo-pill ${c.stage === 'RAW' ? 'cfo-pill-blue' : c.stage === 'CLEAN' ? 'cfo-pill-green' : 'cfo-pill-slate'}`}>{c.stage}</span> },
                { key: 'grade', header: 'Grade', render: (c) => (c.wasteGrade ? wasteGradeLabel(c.wasteGrade) : '—') },
                {
                  key: 'onhand',
                  header: 'On hand (kg)',
                  num: true,
                  render: (c) => (
                    <span className={`font-bold tabular-nums ${c.onHandKg.lt(0) ? 'text-cfo-red' : 'text-cfo-ink'}`}>{kgFormat(c.onHandKg.toFixed(3))}</span>
                  ),
                },
              ]}
              rows={visibleCells}
              rowKey={(c) => c.key}
              empty="No stock cells returned."
            />
          </Section>

          <Section
            title="Store checks"
            description={
              pendingCount > 0
                ? `${pendingCount} check${pendingCount === 1 ? '' : 's'} awaiting authorisation. Posting needs the approver's password and a different pair of hands from the capture.`
                : "Every check, what the books said, what the store counted and the adjustment between them. Posting needs the approver's password; a posted check can be voided but never deleted."
            }
          >
            <DataTable
              columns={[
                {
                  key: 'ref',
                  header: 'Ref',
                  render: (r) => (
                    <span className="block whitespace-nowrap font-mono text-[11px] font-semibold">
                      {r.reconciliationRef}
                      {r.reason.startsWith('[BOOKS RESET') && (
                        <span className="ml-1 rounded bg-cfo-surface-2 px-1 py-0.5 text-[9px] font-bold tracking-wide text-cfo-muted" title="A books reset posting: the cell was zeroed, not counted.">
                          RESET
                        </span>
                      )}
                    </span>
                  ),
                },
                {
                  key: 'date',
                  header: 'Count date',
                  render: (r) => <span className="whitespace-nowrap text-[11px]">{(r.countDate ?? r.createdAt).toLocaleDateString('en-GB')}</span>,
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
                    <span className={`whitespace-nowrap font-bold tabular-nums ${r.adjustmentQtyKg.lt(0) ? 'cfo-variance-neg' : r.adjustmentQtyKg.gt(0) ? 'cfo-variance-pos' : 'text-cfo-muted'}`}>
                      {r.adjustmentQtyKg.gt(0) ? '+' : ''}
                      {kgFormat(r.adjustmentQtyKg.toFixed(3))}
                    </span>
                  ),
                },
                {
                  key: 'reason',
                  header: 'Reason',
                  render: (r) => (
                    <span
                      className="block max-w-[240px] truncate text-[11px] text-cfo-muted"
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
                      <div className="flex flex-wrap items-start gap-1.5">
                        {r.status === 'PENDING' && (
                          <>
                            <SecureOverrideForm
                              action={postStoreCheckAction}
                              id={r.id}
                              reference={r.reconciliationRef}
                              adjustmentKg={`${r.adjustmentQtyKg.gt(0) ? '+' : ''}${r.adjustmentQtyKg.toFixed(3)}`}
                              productLabel={`${r.product.name} · ${r.stage}${r.wasteGrade ? ` · ${wasteGradeLabel(r.wasteGrade)}` : ''}`}
                              isSelfCapture={r.createdById === session.userId}
                            />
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
              rows={recRows}
              rowKey={(r) => r.id}
              empty="No store checks recorded yet."
            />
          </Section>

          <p className="flex items-start gap-1.5 rounded-xl bg-white px-4 py-3 text-[11px] leading-relaxed text-cfo-muted ring-1 ring-slate-900/[0.04]">
            <BsShieldLock size={13} className="mt-0.5 shrink-0 text-cfo-green" aria-hidden />
            <span>
              <span className="font-semibold text-cfo-ink">Security protocol.</span> Posting an override requires the{' '}
              <span className="font-semibold text-cfo-ink">reconciliation.approve</span> permission, the approver&apos;s{' '}
              <span className="font-semibold text-cfo-ink">own password</span> re-entered at the moment of posting, and a person{' '}
              <span className="font-semibold text-cfo-ink">other than the capturer</span> — one pair of hands cannot both state and
              confirm a variance. A director may approve their own capture only by writing a reason, which is stored on the record.
              Every attempt, refused or accepted, is written to the audit trail with the request IP.
            </span>
          </p>
        </>
      )}
    </div>
  );
}
