import type { Metadata } from 'next';
import { BsArrowCounterclockwise, BsCheckLg, BsPencilSquare, BsTrash } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import {
  createOpeningStockAction,
  deleteOpeningStockAction,
  restoreOpeningStockAction,
  reviseOpeningStockAction,
  voidOpeningStockAction,
} from '@/actions/opening-stock';
import { db } from '@/lib/db';
import { runQuery } from '@/lib/data-result';
import { kgFormat } from '@/lib/money';
import { seasonLabel, seasonYearOf } from '@/lib/period';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { MIN_OPENING_REASON, WASTE_GRADES, wasteGradeLabel, type ReconStage } from '@/services/stock-reconciliation-engine';

export const metadata: Metadata = { title: 'Opening Stock' };

const STAGES: Array<{ value: ReconStage; label: string }> = [
  { value: 'RAW', label: 'Raw material' },
  { value: 'CLEAN', label: 'Clean material' },
  { value: 'WASTE', label: 'Waste / by-product' },
];

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export default async function OpeningStockPage({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string }>;
}) {
  const session = await requirePermissionOrRedirect('reconciliation.read');
  const canPost = sessionCan(session, 'reconciliation.approve');
  const params = await searchParams;
  const today = todayIso();
  const seasonYear = seasonYearOf(new Date(`${today}T00:00:00.000Z`));

  const res = await runQuery(async () => {
    const [rows, products] = await Promise.all([
      db.stockReconciliation.findMany({
        where: { isOpeningStock: true },
        orderBy: [{ countDate: 'desc' }, { createdAt: 'desc' }],
        take: 200,
        select: {
          id: true,
          reconciliationRef: true,
          productId: true,
          stage: true,
          wasteGrade: true,
          countDate: true,
          systemQtyKg: true,
          countedQtyKg: true,
          adjustmentQtyKg: true,
          reason: true,
          status: true,
          createdAt: true,
          postedAt: true,
          product: { select: { legacyCode: true, name: true } },
          createdBy: { select: { fullName: true } },
          approvedBy: { select: { fullName: true } },
        },
      }),
      db.product.findMany({
        where: { isActive: true },
        orderBy: { legacyCode: 'asc' },
        select: { id: true, legacyCode: true, name: true },
      }),
    ]);
    return { rows, products };
  }, 'OpeningStock');

  const editing =
    res.ok && params.edit
      ? res.data.rows.find((r) => r.id === params.edit && r.status === 'POSTED') ?? null
      : null;

  const live = res.ok ? res.data.rows.filter((r) => r.status === 'POSTED') : [];
  const liveKg = live.reduce((sum, r) => sum + Number(r.countedQtyKg?.toString() ?? '0'), 0);
  const thisSeason = live.filter((r) => r.countDate && seasonYearOf(r.countDate) === seasonYear);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Milling & Warehouse"
        title="Opening Stock"
        description="The season's starting quantity, product by product and grade by grade. Each entry posts one signed adjustment beside the ERP's own records — nothing is overwritten, and every add, revision and withdrawal keeps who, when and the figure before and after."
      />

      {!res.ok ? (
        <DataUnavailable message="Opening stock could not be loaded." detail={res.error} />
      ) : (
        <>
          {/* Where the season stands, in one strip */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="rounded-2xl bg-white p-3 ring-1 ring-slate-900/[0.04]">
              <span className="block text-[11px] font-bold uppercase tracking-wide text-cfo-muted">Running season</span>
              <span className="mt-0.5 block text-sm font-semibold text-cfo-ink">{seasonLabel(seasonYear)}</span>
            </div>
            <div className="rounded-2xl bg-white p-3 ring-1 ring-slate-900/[0.04]">
              <span className="block text-[11px] font-bold uppercase tracking-wide text-cfo-muted">Opening entries this season</span>
              <span className="mt-0.5 block text-sm font-semibold text-cfo-ink">{thisSeason.length}</span>
            </div>
            <div className="rounded-2xl bg-white p-3 ring-1 ring-slate-900/[0.04]">
              <span className="block text-[11px] font-bold uppercase tracking-wide text-cfo-muted">Opening kg on the books</span>
              <span className="mt-0.5 block text-sm font-semibold text-cfo-ink">{liveKg.toLocaleString('en-GB', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} kg</span>
            </div>
          </div>

          <Section
            title={editing ? `Revise ${editing.reconciliationRef}` : 'Add opening stock'}
            description={
              editing
                ? 'Change the stated figure. The posted adjustment shifts by the same amount, so the cell lands on the new opening; both figures stay on the audit trail.'
                : `State what the store holds at the start of the season. The adjustment is the difference between this figure and the books on the entry date, so the opening sets the balance rather than adding to it. Reason: at least ${MIN_OPENING_REASON} characters.`
            }
          >
            {canPost ? (
              <FormShell
                action={editing ? reviseOpeningStockAction : createOpeningStockAction}
                className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
              >
                {editing && <input type="hidden" name="id" value={editing.id} />}
                {editing && <input type="hidden" name="productId" value={editing.productId} />}
                {editing && <input type="hidden" name="stage" value={editing.stage} />}
                {editing && <input type="hidden" name="wasteGrade" value={editing.wasteGrade ?? ''} />}

                <Field label="Product">
                  {editing ? (
                    <TextInput value={`${editing.product.legacyCode} — ${editing.product.name}`} disabled readOnly />
                  ) : (
                    <Select name="productId" required defaultValue="">
                      <option value="" disabled>Select…</option>
                      {res.data.products.map((p) => (
                        <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>
                      ))}
                    </Select>
                  )}
                </Field>

                <Field label="Stage">
                  {editing ? (
                    <TextInput value={STAGES.find((s) => s.value === editing.stage)?.label ?? editing.stage} disabled readOnly />
                  ) : (
                    <Select name="stage" defaultValue="RAW">
                      {STAGES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                    </Select>
                  )}
                </Field>

                <Field label="Waste grade" hint="Waste stage only — the grade carries its own balance.">
                  {editing ? (
                    <TextInput value={editing.wasteGrade ? wasteGradeLabel(editing.wasteGrade) : '—'} disabled readOnly />
                  ) : (
                    <Select name="wasteGrade" defaultValue="">
                      <option value="">Not a waste grade</option>
                      {WASTE_GRADES.map((g) => <option key={g} value={g}>{wasteGradeLabel(g)}</option>)}
                    </Select>
                  )}
                </Field>

                <Field label="Opening quantity (kg)">
                  <TextInput
                    name="openingKg"
                    required
                    inputMode="decimal"
                    placeholder="0.000"
                    defaultValue={editing?.countedQtyKg?.toString() ?? ''}
                  />
                </Field>

                <Field label="Entry date" hint="The day the store was counted — that is the date the balance is set at.">
                  <TextInput
                    name="entryDate"
                    type="date"
                    required
                    defaultValue={editing?.countDate ? editing.countDate.toISOString().slice(0, 10) : today}
                  />
                </Field>

                <Field label="Reason / source">
                  <TextArea
                    name="reason"
                    required
                    rows={2}
                    minLength={MIN_OPENING_REASON}
                    placeholder="Where does this figure come from? e.g. store count sheet 12/12/2026 signed by the store keeper"
                    defaultValue={editing?.reason ?? ''}
                  />
                </Field>

                <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-3">
                  <SubmitButton>{editing ? 'Save revision' : 'Post opening stock'}</SubmitButton>
                  {editing && (
                    <a href="/inventory/opening-stock" className="text-[12px] font-semibold text-cfo-muted hover:text-cfo-ink">
                      Cancel
                    </a>
                  )}
                  {editing && (
                    <span className="text-[11px] text-cfo-muted">
                      Books on the entry date were {kgFormat(editing.systemQtyKg ?? '0')} kg.
                    </span>
                  )}
                </div>
              </FormShell>
            ) : (
              <p className="text-[12px] text-cfo-muted">Your role can read opening stock but not set it.</p>
            )}
          </Section>

          <DataTable
            columns={[
              {
                key: 'ref',
                header: 'Ref',
                className: 'whitespace-nowrap',
                render: (r) => <span className="font-mono text-[11px] font-semibold">{r.reconciliationRef}</span>,
              },
              {
                key: 'date',
                header: 'Entry date',
                render: (r) => (
                  <span>
                    {r.countDate ? r.countDate.toLocaleDateString('en-GB', { timeZone: 'UTC' }) : '—'}
                    {r.countDate && (
                      <span className="ml-1 text-[10px] text-cfo-muted">S{seasonYearOf(r.countDate)}</span>
                    )}
                  </span>
                ),
              },
              {
                key: 'product',
                header: 'Product / grade',
                render: (r) => (
                  <span>
                    <span className="font-medium">{r.product.legacyCode}</span>
                    <span className="text-cfo-muted"> · {r.stage}</span>
                    {r.wasteGrade && <span className="text-cfo-muted"> · {wasteGradeLabel(r.wasteGrade)}</span>}
                  </span>
                ),
              },
              {
                key: 'system',
                header: 'Books before kg',
                num: true,
                render: (r) => (r.systemQtyKg === null ? <span className="text-cfo-muted">—</span> : kgFormat(r.systemQtyKg)),
              },
              {
                key: 'opening',
                header: 'Opening kg',
                num: true,
                render: (r) => <span className="font-semibold">{kgFormat(r.countedQtyKg ?? '0')}</span>,
              },
              {
                key: 'adjustment',
                header: 'Posted kg',
                num: true,
                render: (r) => (
                  <span className={r.adjustmentQtyKg.lt(0) ? 'cfo-variance-neg' : 'cfo-variance-pos'}>
                    {kgFormat(r.adjustmentQtyKg)}
                  </span>
                ),
              },
              { key: 'status', header: 'Status', render: (r) => <Pill status={r.status} /> },
              {
                key: 'who',
                header: 'Posted by',
                render: (r) => (
                  <span className="text-[11px]">
                    {r.createdBy.fullName}
                    {r.approvedBy && r.approvedBy.fullName !== r.createdBy.fullName && (
                      <span className="text-cfo-muted"> / {r.approvedBy.fullName}</span>
                    )}
                    <span className="block text-[10px] text-cfo-muted">
                      {r.postedAt ? r.postedAt.toLocaleString('en-GB', { timeZone: 'Africa/Lagos' }) : '—'}
                    </span>
                  </span>
                ),
              },
              {
                key: 'reason',
                header: 'Reason',
                className: 'max-w-[240px]',
                render: (r) => (
                  <span className="block truncate text-[11px] text-cfo-muted" title={r.reason}>
                    {r.reason}
                  </span>
                ),
              },
              {
                key: 'actions',
                header: '',
                render: (r) =>
                  !canPost ? null : r.status === 'POSTED' ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <a
                        href={`/inventory/opening-stock?edit=${r.id}`}
                        className="inline-flex items-center gap-1 rounded-md bg-cfo-surface-2 px-2 py-1 text-[11px] font-semibold text-cfo-ink hover:bg-slate-200"
                      >
                        <BsPencilSquare size={11} aria-hidden /> Revise
                      </a>
                      <form action={voidOpeningStockAction} className="flex items-center gap-1">
                        <input type="hidden" name="id" value={r.id} />
                        <input
                          name="note"
                          required
                          minLength={MIN_OPENING_REASON}
                          placeholder="Why void? (12+)"
                          className="w-[110px] rounded-md border border-slate-200 px-1.5 py-1 text-[11px]"
                        />
                        <button type="submit" className="inline-flex items-center gap-1 rounded-md bg-cfo-red-soft px-2 py-1 text-[11px] font-semibold text-cfo-red">
                          Void
                        </button>
                      </form>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <form action={restoreOpeningStockAction}>
                        <input type="hidden" name="id" value={r.id} />
                        <button type="submit" className="inline-flex items-center gap-1 rounded-md bg-cfo-green-soft px-2 py-1 text-[11px] font-semibold text-cfo-green">
                          <BsArrowCounterclockwise size={11} aria-hidden /> Restore
                        </button>
                      </form>
                      <form action={deleteOpeningStockAction}>
                        <input type="hidden" name="id" value={r.id} />
                        <button type="submit" className="inline-flex items-center gap-1 rounded-md bg-cfo-surface-2 px-2 py-1 text-[11px] font-semibold text-cfo-muted hover:text-cfo-ink">
                          <BsTrash size={11} aria-hidden /> Delete
                        </button>
                      </form>
                    </div>
                  ),
              },
            ]}
            rows={res.data.rows}
            rowKey={(r) => r.id}
            empty="No opening stock recorded yet — the season starts from whatever the ERP's own movements say."
          />

          <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-cfo-muted">
            <BsCheckLg size={12} className="mt-0.5 shrink-0 text-cfo-green" aria-hidden />
            <span>
              Every entry above is a posted reconciliation of the opening kind, so it flows through stock position,
              valuation, costing and every report. The audit log holds each add (POST_OPENING), revision
              (REVISE_OPENING), withdrawal (VOID_OPENING), restoration (RESTORE_OPENING) and deletion (DELETE_OPENING)
              with the actor, the IP and the figures either side of the change.
            </span>
          </p>
        </>
      )}
    </div>
  );
}
