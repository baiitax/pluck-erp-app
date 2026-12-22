'use client';

import { useState } from 'react';
import { BsCheckLg, BsPlusCircle, BsTrash, BsX } from 'react-icons/bs';

import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createBatchExpensesAction } from '@/actions/finance';
import type { ActionState } from '@/actions/finance';
import { createExpenseAction } from '@/actions/treasury';
import { createExpenseCategoryAction } from '@/actions/factory';

type Cat = { id: string; name: string; costBucket: string };
type PendingRow = { id: string; ref: string; description: string; amountNgn: string; date: string; vendor: string; bucket: string; by: string; category: string; selfCaptured: boolean; budgetGuard?: { status: string; message: string; allow: boolean; requiresCfoOverride?: boolean } | null };
type RowDraft = { categoryId: string; description: string; amountNgn: string; vendorName: string };

const TABS = [
  { id: 'single', label: 'Single / Logistics Entry' },
  { id: 'batch', label: 'Batch Factory Sheet' },
  { id: 'approve', label: 'Approval Queue' },
  { id: 'categories', label: 'Category Mapper' },
] as const;

export default function ExpenseTabs({
  canCapture, categories, pending, canApprove, decideAction,
}: {
  canCapture: boolean;
  categories: Cat[];
  pending: PendingRow[];
  canApprove: boolean;
  decideAction: (fd: FormData) => Promise<void>;
}) {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('single');
  const today = new Date().toISOString().slice(0, 10);

  return (
    <section className="cfo-card overflow-hidden">
      <div className="flex flex-wrap gap-1 border-b border-cfo-line bg-cfo-surface-2 px-3 pt-3">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-t-lg px-3.5 py-2 text-[12px] font-bold transition-colors ${tab === t.id ? 'bg-white text-cfo-ink shadow-cfo-card' : 'text-cfo-muted hover:text-cfo-ink'}`}
          >
            {t.label}
            {t.id === 'approve' && pending.length > 0 && <span className="ml-1.5 rounded-full bg-cfo-orange px-1.5 py-0.5 text-[10px] text-white">{pending.length}</span>}
          </button>
        ))}
      </div>

      <div className="p-4">
        {tab === 'single' && (
          canCapture ? (
            <FormShell action={createExpenseAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Category">
                <Select name="categoryId" required defaultValue="">
                  <option value="" disabled>Select category…</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name} — {c.costBucket.replaceAll('_', ' ')}</option>)}
                </Select>
              </Field>
              <Field label="Expense date"><TextInput name="expenseDate" type="date" defaultValue={today} required /></Field>
              <Field label="Amount (NGN)"><TextInput name="amountNgn" type="number" step="0.01" min="0.01" required /></Field>
              <Field label="Vendor (optional)"><TextInput name="vendorName" /></Field>
              <Field label="Truck no. (logistics)"><TextInput name="truckNo" placeholder="e.g. KMC-482-XA" /></Field>
              <div className="sm:col-span-2 lg:col-span-3">
                <Field label="Description"><TextArea name="description" required placeholder="What was spent and on what" /></Field>
              </div>
              <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Submit Expense</SubmitButton></div>
            </FormShell>
          ) : <p className="text-[12px] text-cfo-muted">Your role can view expenses but not capture them.</p>
        )}

        {tab === 'batch' && (
          canCapture ? <BatchSheet categories={categories} defaultDate={today} /> : <p className="text-[12px] text-cfo-muted">Your role cannot capture expenses.</p>
        )}

        {tab === 'approve' && (
          <div className="space-y-2">
            {pending.length === 0 && <p className="rounded-lg bg-cfo-green-soft px-3 py-2 text-[12px] font-semibold text-cfo-green">No expenses awaiting approval.</p>}
            {pending.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-cfo-line bg-cfo-surface-2 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-[12px] font-bold text-cfo-ink">{p.ref} · ₦{Number(p.amountNgn).toLocaleString('en-US', { minimumFractionDigits: 2 })}</p>
                  <p className="text-[11px] text-cfo-muted">{p.description} · {p.category} · {p.bucket} · {p.date} · by {p.by}</p>
                  {p.budgetGuard && (
                    <p className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      p.budgetGuard.status === 'OK' ? 'bg-emerald-100 text-emerald-800'
                      : p.budgetGuard.status === 'BLOCK' ? 'bg-rose-100 text-rose-700'
                      : p.budgetGuard.status === 'NO_BUDGET' ? 'bg-slate-100 text-slate-600'
                      : 'bg-amber-100 text-amber-800'
                    }`} title={p.budgetGuard.message}>budget: {p.budgetGuard.status}</p>
                  )}
                </div>
                {canApprove ? (
                  <div className="flex items-center gap-1.5">
                    <ApproveButton
                      action={decideAction}
                      id={p.id}
                      decision="APPROVED"
                      selfCaptured={p.selfCaptured}
                      guardBlocked={p.budgetGuard?.status === 'BLOCK'}
                      guardRequiresOverride={p.budgetGuard?.requiresCfoOverride === true}
                      guardMessage={p.budgetGuard?.message}
                    />
                    <ApproveButton action={decideAction} id={p.id} decision="REJECTED" />
                  </div>
                ) : <span className="text-[11px] text-cfo-muted">CFO/Director approval required</span>}
              </div>
            ))}
          </div>
        )}

        {tab === 'categories' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {categories.map((c) => (
                <div key={c.id} className="flex items-center justify-between rounded-lg border border-cfo-line px-3 py-2 text-[12px]">
                  <span className="font-semibold text-cfo-ink">{c.name}</span>
                  <span className="cfo-pill cfo-pill-slate">{c.costBucket.replaceAll('_', ' ')}</span>
                </div>
              ))}
            </div>
            {canCapture && (
              <FormShell action={createExpenseCategoryAction} className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <Field label="Category name"><TextInput name="name" required /></Field>
                <Field label="Cost bucket">
                  <Select name="costBucket" defaultValue="DIRECT_FACTORY">
                    <option value="DIRECT_FACTORY">Direct Factory</option>
                    <option value="EXPORT_LOGISTICS">Export Logistics</option>
                    <option value="ADMIN_OVERHEAD">Admin Overhead</option>
                    <option value="DIRECTOR_DRAW">Director Draw</option>
                    <option value="OTHER_REVENUE_OFFSET">Other Revenue Offset</option>
                    <option value="STOCK_WRITE_OFF">Stock Write-off (below operating profit)</option>
                    <option value="DEPRECIATION">Depreciation (non-cash)</option>
                  </Select>
                </Field>
                <Field label="Description"><TextInput name="description" /></Field>
                <div className="flex items-end"><SubmitButton>Add Category</SubmitButton></div>
              </FormShell>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function ApproveButton({
  action, id, decision, selfCaptured, guardBlocked, guardRequiresOverride, guardMessage,
}: {
  action: (fd: FormData) => Promise<void>;
  id: string;
  decision: 'APPROVED' | 'REJECTED';
  selfCaptured?: boolean;
  guardBlocked?: boolean;
  guardRequiresOverride?: boolean;
  guardMessage?: string;
}) {
  const [pending, setPending] = useState(false);
  async function go() {
    // Self-approval by a director requires a written justification; ask before
    // posting so the refusal is never silent.
    let justification: string | undefined;
    if (selfCaptured && decision === 'APPROVED') {
      const j = window.prompt('You captured this expense too. Say why no second approver is available (at least 12 characters). This is stored on the record.');
      if (j === null) return;
      justification = j.trim();
    }
    //  Pre-spend budget guard: a blocked approval needs a CFO / Director
    //  override (the server refuses a non-executive's checkbox). A strict hard
    //  cap cannot be overridden at all — say so rather than letting the click
    //  bounce off the server.
    let budgetOverride = false;
    if (decision === 'APPROVED' && guardBlocked) {
      if (!guardRequiresOverride) {
        window.alert(`This expense is blocked by the budget hard cap. ${guardMessage ?? ''}`.trim());
        return;
      }
      const ok = window.confirm(`Budget guard BLOCK: ${guardMessage ?? 'the line is exhausted.'}\n\nGrant a CFO/Director budget override and approve anyway?`);
      if (!ok) return;
      budgetOverride = true;
    }
    setPending(true);
    const fd = new FormData();
    fd.set('id', id);
    fd.set('decision', decision);
    if (justification) fd.set('selfApprovalReason', justification);
    if (budgetOverride) fd.set('budgetOverride', 'YES');
    try {
      await action(fd);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      window.alert(msg.slice(0, 400));
    }
    setPending(false);
  }
  const isApprove = decision === 'APPROVED';
  return (
    <button
      type="button"
      disabled={pending}
      onClick={go}
      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold disabled:opacity-50 ${isApprove ? 'bg-cfo-green text-white' : 'border border-cfo-line bg-white text-cfo-red'}`}
    >
      {isApprove ? <BsCheckLg size={11} aria-hidden /> : <BsX size={13} aria-hidden />} {isApprove ? 'Approve' : 'Reject'}
    </button>
  );
}

function BatchSheet({ categories, defaultDate }: { categories: Cat[]; defaultDate: string }) {
  const [date, setDate] = useState(defaultDate);
  const [rows, setRows] = useState<RowDraft[]>([{ categoryId: '', description: '', amountNgn: '', vendorName: '' }]);
  const [state, setState] = useState<ActionState>({});
  const [pending, setPending] = useState(false);

  const set = (i: number, k: keyof RowDraft, v: string) => setRows((r) => r.map((row, idx) => (idx === i ? { ...row, [k]: v } : row)));
  const total = rows.reduce((s, r) => s + (Number(r.amountNgn) || 0), 0);
  const valid = rows.length > 0 && rows.every((r) => r.categoryId && r.description.trim() && Number(r.amountNgn) > 0);

  async function submit() {
    if (!valid) return;
    setPending(true);
    const fd = new FormData();
    fd.set('expenseDate', date);
    fd.set('rows', JSON.stringify(rows.map((r) => ({ categoryId: r.categoryId, description: r.description.trim(), amountNgn: r.amountNgn, vendorName: r.vendorName }))));
    const res = await createBatchExpensesAction({}, fd);
    setPending(false);
    setState(res);
    if (res.ok) setRows([{ categoryId: '', description: '', amountNgn: '', vendorName: '' }]);
  }

  return (
    <div className="space-y-3">
      {state.error && <p className="rounded-lg bg-cfo-red-soft px-3 py-2 text-[12px] font-semibold text-cfo-red">{state.error}</p>}
      {state.ok && state.message && <p className="rounded-lg bg-cfo-green-soft px-3 py-2 text-[12px] font-semibold text-cfo-green">{state.message}</p>}

      <div className="flex flex-wrap items-end gap-3">
        <Field label="Expense date"><TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <button type="button" onClick={() => setRows((r) => [...r, { categoryId: '', description: '', amountNgn: '', vendorName: '' }])} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-cfo-line bg-white px-3 text-[12px] font-semibold text-cfo-ink">
          <BsPlusCircle size={13} aria-hidden /> Add row
        </button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-cfo-line">
        <table className="cfo-table">
          <thead><tr><th>Category</th><th>Description</th><th className="text-right">Amount (NGN)</th><th>Vendor</th><th></th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td className="p-1.5">
                  <Select value={r.categoryId} onChange={(e) => set(i, 'categoryId', e.target.value)}>
                    <option value="">Select…</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </Select>
                </td>
                <td className="p-1.5"><TextInput value={r.description} onChange={(e) => set(i, 'description', e.target.value)} placeholder="Daily factory expense" /></td>
                <td className="p-1.5"><TextInput type="number" step="0.01" min="0" value={r.amountNgn} onChange={(e) => set(i, 'amountNgn', e.target.value)} className="text-right" /></td>
                <td className="p-1.5"><TextInput value={r.vendorName} onChange={(e) => set(i, 'vendorName', e.target.value)} /></td>
                <td className="p-1.5 text-center">
                  <button type="button" onClick={() => setRows((rr) => rr.filter((_, idx) => idx !== i))} disabled={rows.length === 1} className="rounded p-1 text-cfo-red disabled:opacity-30" aria-label="Remove row"><BsTrash size={12} /></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[12px] font-semibold text-cfo-ink">Batch total: ₦{total.toLocaleString('en-US', { minimumFractionDigits: 2 })}</p>
        <SubmitButton type="button" disabled={!valid || pending} onClick={submit}><BsPlusCircle size={13} aria-hidden /> Submit {rows.length} row(s)</SubmitButton>
      </div>
    </div>
  );
}
