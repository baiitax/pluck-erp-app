import type { Metadata } from 'next';

import { FarmHero, FarmStat, FarmSubnav } from '@/components/farm/FarmNav';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import DataTable, { type Column } from '@/components/ui/DataTable';
import Pill from '@/components/ui/Pill';
import { createFarmExpenseAction } from '@/actions/farm';
import { db } from '@/lib/db';
import { moneyNGN, toDecimal } from '@/lib/money';
import { requireFarmOrRedirect, sessionCan } from '@/lib/session';
import { resolveFarmScope } from '@/lib/farm-scope';

export const metadata: Metadata = { title: 'Farm Expenses' };

interface Row {
  id: string;
  ref: string;
  date: string;
  description: string;
  category: string;
  amount: string;
  status: string;
  by: string;
}

export default async function FarmExpensesPage() {
  const session = await requireFarmOrRedirect();
  const scope = await resolveFarmScope(session);
  const canCapture = sessionCan(session, 'expenses.capture');

  const [expenses, categories, manager] = await Promise.all([
    db.expense.findMany({
      where: { division: 'POULTRY_FARM' },
      include: { category: { select: { name: true } }, expenseBy: { select: { fullName: true } } },
      orderBy: { expenseDate: 'desc' },
      take: 200,
    }),
    db.expenseCategory.findMany({ where: { isActive: true }, select: { id: true, name: true, costBucket: true }, orderBy: { name: 'asc' } }),
    db.farmManager.findUnique({ where: { userId: session.userId } }),
  ]);

  const rows: Row[] = expenses.map((e) => ({
    id: e.id,
    ref: e.expenseRef,
    date: e.expenseDate.toLocaleDateString('en-GB'),
    description: e.description,
    category: e.category.name,
    amount: moneyNGN(e.amountNgn, { code: false }),
    status: String(e.status),
    by: e.expenseBy.fullName,
  }));

  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  const monthTotal = expenses.filter((e) => e.expenseDate >= monthStart && ['APPROVED', 'PAID'].includes(String(e.status))).reduce((a, e) => a.plus(toDecimal(e.amountNgn)), toDecimal(0));
  const pending = expenses.filter((e) => String(e.status) === 'PENDING').length;
  const dailyLimit = manager ? toDecimal(manager.dailyExpenseRequestLimitNgn) : null;

  const columns: Column<Row>[] = [
    { key: 'ref', header: 'Ref', render: (r) => <span className="font-mono text-[11px] font-semibold">{r.ref}</span>, sortValue: (r) => r.ref },
    { key: 'date', header: 'Date', render: (r) => r.date },
    { key: 'description', header: 'Description', render: (r) => r.description },
    { key: 'category', header: 'Category', render: (r) => r.category },
    { key: 'amount', header: 'Amount', num: true, render: (r) => r.amount },
    { key: 'status', header: 'Status', render: (r) => <Pill status={r.status} /> },
    { key: 'by', header: 'By', render: (r) => r.by },
  ];

  return (
    <div className="space-y-5 text-[#14200D]">
      <FarmHero
        title="Farm Expenses"
        subtitle="Daily farm costs — fuel, casual labour, water, repairs and sundries — posted to the POULTRY_FARM division so they never mix with the gum-arabic export ledger."
      >
        <div className="border-t border-white/10 px-5 py-3 sm:px-6"><FarmSubnav current="/farm/expenses" /></div>
      </FarmHero>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <FarmStat label="This month (approved)" value={moneyNGN(monthTotal, { code: false })} />
        <FarmStat label="Pending approval" value={String(pending)} tone={pending > 0 ? 'warn' : 'neutral'} />
        <FarmStat label="Total entries" value={String(expenses.length)} />
        <FarmStat label="Your daily request limit" value={dailyLimit ? moneyNGN(dailyLimit, { code: false }) : session.role === 'FARM_MANAGER' ? '—' : 'Unlimited'} sub={dailyLimit ? 'CFO approval above this' : undefined} />
      </section>

      {canCapture && (
        <section className="rounded-xl border border-[#DDE3DA] bg-white p-4">
          <h2 className="text-[13px] font-bold">Record a farm expense</h2>
          <p className="mt-1 text-[11.5px] leading-5 text-[#5F6B57]">Filed to the POULTRY_FARM division and routed through the standard expense approval queue. Above your daily limit, the CFO must sign off.</p>
          <FormShell action={createFarmExpenseAction} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Expense date"><TextInput name="expenseDate" type="date" required defaultValue={new Date().toISOString().slice(0, 10)} /></Field>
            <Field label="Category">
              <Select name="categoryId" required defaultValue="">
                <option value="" disabled>Select category…</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name} — {c.costBucket.replaceAll('_', ' ')}</option>)}
              </Select>
            </Field>
            <Field label="Description"><TextInput name="description" required placeholder="e.g. Diesel for brooder generator" /></Field>
            <Field label="Amount (₦)"><TextInput name="amountNgn" type="number" min={0} step="0.01" required /></Field>
            <Field label="Vendor (optional)"><TextInput name="vendorName" placeholder="Optional" /></Field>
            <div className="sm:col-span-2 lg:col-span-3">
              <Field label="Notes"><TextArea name="notes" rows={2} placeholder="Optional context for the approver" /></Field>
            </div>
            <div className="lg:col-span-4 flex justify-end"><SubmitButton>Submit farm expense</SubmitButton></div>
          </FormShell>
        </section>
      )}

      <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} empty="No farm expenses recorded yet." />
    </div>
  );
}
