import type { Metadata } from 'next';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import DecisionForm from '@/components/forms/DecisionForm';
import ExpenseTabs from '@/components/forms/ExpenseTabs';
import { decideExpenseAction } from '@/actions/finance';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { defaultYearFor, parseSeason, parseYear, resolvePeriod } from '@/lib/period';
import { moneyCompact } from '@/lib/money';
import { COST_BUCKET_TO_GL_CODE, guardForRequest, loadGuardContext } from '@/services/fpa/pre-spend';

export const metadata: Metadata = { title: 'Expenses' };

export default async function ExpensesPage({ searchParams }: { searchParams: Promise<{ season?: string; year?: string }> }) {
  const session = await requirePermissionOrRedirect('expenses.read');
  const canCapture = sessionCan(session, 'expenses.capture');
  const canApprove = sessionCan(session, 'expenses.approve');
  const sp = await searchParams;
  const period = resolvePeriod(parseSeason(sp.season), parseYear(sp.year, defaultYearFor(parseSeason(sp.season))));

  const res = await runQuery(async () => {
    const [expenses, pending, categories, buckets] = await Promise.all([
      db.expense.findMany({
        orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }],
        take: 200,
        select: {
          id: true, expenseRef: true, description: true, amountNgn: true, expenseDate: true, vendorName: true, truckNo: true, status: true, costBucket: true,
          category: { select: { name: true } }, expenseBy: { select: { fullName: true } }, approvedBy: { select: { fullName: true } },
        },
      }),
      db.expense.findMany({
        where: { status: 'PENDING' },
        orderBy: { expenseDate: 'asc' },
        select: { id: true, expenseRef: true, description: true, amountNgn: true, expenseDate: true, vendorName: true, costBucket: true, expenseById: true, category: { select: { name: true } }, expenseBy: { select: { fullName: true } } },
      }),
      db.expenseCategory.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, costBucket: true } }),
      db.$queryRawUnsafe<Array<{ cost_bucket: string; total: string }>>(
        `SELECT cost_bucket, COALESCE(SUM(amount_ngn),0)::text AS total FROM public.expenses
         WHERE status IN ('APPROVED','PAID') AND expense_date >= $1::date AND expense_date < $2::date GROUP BY cost_bucket ORDER BY 2 DESC`,
        period.start, period.end,
      ),
    ]);
    //  Budget guard annotation for the pending queue: shows each approver the
    //  budget verdict (OK/WATCH/WARN/BLOCK/NO_BUDGET) before they sign off.
    const guardCtx = await loadGuardContext(period.start.getUTCFullYear()).catch(() => null);
    const pendingGuard = new Map<string, { status: string; message: string; allow: boolean; requiresCfoOverride: boolean } | null>();
    if (guardCtx) {
      for (const e of pending) {
        const code = COST_BUCKET_TO_GL_CODE[e.costBucket] ?? null;
        const div = e.category?.name?.toLowerCase().includes('farm') ? 'POULTRY_FARM' : 'CORPORATE_HQ';
        const g = guardForRequest(guardCtx, { glAccountCode: code, division: div, amountNgn: e.amountNgn });
        pendingGuard.set(e.id, { status: g.status, message: g.message, allow: g.allow, requiresCfoOverride: g.requiresCfoOverride });
      }
    }
    return { expenses, pending, categories, buckets, pendingGuard };
  }, 'Expenses');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Finance & Governance"
        title="Expense Capture & Approval"
        description="Single, logistics and batch daily factory entries all inherit their cost bucket from the category (DIRECT_FACTORY conversion pool, EXPORT_LOGISTICS, ADMIN_OVERHEAD, DIRECTOR_DRAW, or OTHER_REVENUE_OFFSET)."
      />
      {!res.ok ? (
        <DataUnavailable message="Expense ledger could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {res.data.buckets.map((b) => (
              <div key={b.cost_bucket} className="cfo-card cfo-card-pad">
                <p className="cfo-kpi-label">{b.cost_bucket.replaceAll('_', ' ')}</p>
                <p className="mt-1 text-[18px] font-bold tabular text-cfo-ink">{moneyCompact(b.total, 'NGN')}</p>
              </div>
            ))}
          </div>

          <ExpenseTabs
            canCapture={canCapture}
            categories={res.data.categories}
            pending={res.data.pending.map((e) => ({
              id: e.id, ref: e.expenseRef, description: e.description, amountNgn: e.amountNgn.toString(), date: e.expenseDate.toLocaleDateString('en-GB'),
              vendor: e.vendorName ?? '—', bucket: e.costBucket.replaceAll('_', ' '), by: e.expenseBy.fullName, category: e.category.name,
              selfCaptured: e.expenseById === session.userId,
              budgetGuard: res.data.pendingGuard.get(e.id) ?? null,
            }))}
            canApprove={canApprove}
            decideAction={decideExpenseAction}
          />

          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Full Expense Ledger</h3></header>
            <table className="cfo-table">
              <thead><tr><th>Ref</th><th>Date</th><th>Description</th><th>Category</th><th>Bucket</th><th className="text-right">Amount</th><th>Status</th><th>By</th></tr></thead>
              <tbody>
                {res.data.expenses.map((e) => (
                  <tr key={e.id}>
                    <td className="font-mono text-[11px] font-semibold">{e.expenseRef}</td>
                    <td>{e.expenseDate.toLocaleDateString('en-GB')}</td>
                    <td className="max-w-[240px] truncate">{e.description}{e.vendorName && <span className="block text-[10.5px] text-cfo-muted">{e.vendorName}{e.truckNo ? ` · ${e.truckNo}` : ''}</span>}</td>
                    <td className="text-[11.5px]">{e.category.name}</td>
                    <td><span className="cfo-pill cfo-pill-slate">{e.costBucket.replaceAll('_', ' ')}</span></td>
                    <td className="cfo-num"><Money value={e.amountNgn} currency="NGN" className="font-bold" /></td>
                    <td><Pill status={e.status} /></td>
                    <td className="text-[11px]">{e.expenseBy.fullName}{e.approvedBy && <span className="block text-[10px] text-cfo-muted">app. {e.approvedBy.fullName}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}
