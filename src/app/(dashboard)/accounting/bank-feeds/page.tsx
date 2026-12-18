import type { Metadata } from 'next';

import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import {
  BatchAcceptMatchesButton,
  CategorizeFeedLineDrawer,
  ExcludeFeedLineButton,
  ImportStatementDrawer,
  MatchFeedLineButton,
  NewBankRuleDrawer,
  TransferDrawer,
  UndoCategorizeButton,
  type GlAccountOption,
  type TaxCodeOption,
} from '@/components/accounting/AccountingDrawers';
import { requireAccountingOrRedirect } from '@/lib/session';
import { db } from '@/lib/db';
import { money, toDecimal } from '@/lib/money';

export const metadata: Metadata = { title: 'Bank Feeds' };

/**
 * `/accounting/bank-feeds` — statement import, 3-tier matching, categorisation.
 *
 * The review queue shows every FOR_REVIEW statement line with its suggested
 * match (confidence %) and matching rule. The accountant either accepts the
 * match in one click, categorises the line (single or split, VAT + division on
 * each line), records an inter-bank transfer, or excludes it with a reason.
 */
export default async function BankFeedsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; line?: string }>;
}) {
  await requireAccountingOrRedirect();
  const sp = await searchParams;
  const statusFilter = ['FOR_REVIEW', 'MATCHED', 'CATEGORIZED', 'EXCLUDED'].includes(sp.status ?? '') ? sp.status! : 'FOR_REVIEW';

  const [banks, accounts, taxCodes, feedLines, bankTxs, rules, counts] = await Promise.all([
    db.bankAccount.findMany({ where: { isActive: true }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, accountName: true, accountNumber: true, currency: true } }),
    db.glAccount.findMany({ where: { isActive: true }, orderBy: { accountCode: 'asc' }, select: { id: true, accountCode: true, name: true, accountType: true, isControlAccount: true } }),
    db.taxCode.findMany({ where: { isActive: true }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, taxKind: true, ratePct: true } }),
    db.bankStatementFeedLine.findMany({
      where: { status: statusFilter as never },
      orderBy: [{ txDate: 'desc' }, { createdAt: 'desc' }],
      take: 200,
      include: { bankAccount: { select: { bankName: true, accountNumber: true } } },
    }),
    db.bankTransaction.findMany({ where: { reconcileStatus: { in: ['UNRECONCILED', 'CLEARED'] } }, orderBy: { txDate: 'desc' }, take: 250, select: { id: true, txRef: true, bankAccountId: true, txDate: true, direction: true, amount: true, description: true, reference: true } }),
    db.bankFeedRule.findMany({ where: { isActive: true }, orderBy: { priority: 'asc' }, take: 20, select: { id: true, ruleName: true, matchMode: true, matchPattern: true, priority: true, actionType: true } }),
    db.bankStatementFeedLine.groupBy({ by: ['status'], _count: { _all: true } }),
  ]);

  const countOf = (s: string): number => counts.find((c) => c.status === s)?._count._all ?? 0;

  const bankOptions = banks.map((b) => ({ id: b.id, label: `${b.bankName} · ${b.accountName} · ${b.accountNumber}` }));
  const accountsList: GlAccountOption[] = accounts.map((a) => ({ id: a.id, accountCode: a.accountCode, name: a.name, accountType: a.accountType, isControlAccount: a.isControlAccount }));
  const taxList: TaxCodeOption[] = taxCodes.map((t) => ({ id: t.id, code: t.code, name: t.name, taxKind: t.taxKind, ratePct: String(t.ratePct) }));

  // For each feed line compute the best suggestion against the open bank transactions.
  const suggestionFor = (line: typeof feedLines[number]) => {
    const lineRef = (line.externalReference ?? '').trim().toLowerCase();
    let best: { txId: string; confidence: number; label: string } | null = null;
    for (const t of bankTxs) {
      if (t.bankAccountId !== line.bankAccountId) continue;
      if (t.direction !== line.direction) continue;
      if (!toDecimal(t.amount).eq(toDecimal(line.amount))) continue;
      const days = Math.abs((t.txDate.getTime() - line.txDate.getTime()) / 86_400_000);
      const txRef = (t.reference ?? t.txRef).trim().toLowerCase();
      let confidence = 0;
      if (lineRef && txRef && (lineRef === txRef || lineRef.includes(txRef) || txRef.includes(lineRef)) && days <= 7) confidence = 100 - Math.min(5, Math.round(days));
      else if (days <= 5) confidence = 90 - Math.min(15, Math.round(days * 3));
      if (confidence > 0 && (!best || confidence > best.confidence)) best = { txId: t.id, confidence, label: `${t.txRef} · ${t.description.slice(0, 50)}` };
    }
    return best;
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · Banking"
        title="Bank Feeds"
        description="Import a bank statement CSV, match statement lines to ERP transactions in one click (auto-suggested at 90–100% confidence), or categorise a line straight into the ledger."
        actions={
          <>
            <BatchAcceptMatchesButton />
            <NewBankRuleDrawer accounts={accountsList} taxCodes={taxList} />
          </>
        }
        primaryAction={<ImportStatementDrawer banks={bankOptions} />}
      />

      <section className="grid gap-3 sm:grid-cols-4">
        {[
          { label: 'For review', value: countOf('FOR_REVIEW'), status: 'FOR_REVIEW' },
          { label: 'Matched', value: countOf('MATCHED'), status: 'MATCHED' },
          { label: 'Categorized', value: countOf('CATEGORIZED'), status: 'CATEGORIZED' },
          { label: 'Excluded', value: countOf('EXCLUDED'), status: 'EXCLUDED' },
        ].map((s) => (
          <a key={s.status} href={`/accounting/bank-feeds?status=${s.status}`} className={`rounded-xl border p-3 ${statusFilter === s.status ? 'border-[#0C8838] bg-[#EFF3ED]' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">{s.label}</p>
            <p className="num mt-1 text-[18px] font-bold tabular-nums text-[#111C09]">{s.value}</p>
          </a>
        ))}
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-[13px] font-bold text-[#111C09]">Statement lines — {statusFilter.replaceAll('_', ' ')}</h2>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                {['Date', 'Bank account', 'Description', 'Reference', 'Amount', 'Status', 'Suggestion / action'].map((h) => (
                  <th key={h} className={`px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${h === 'Amount' ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {feedLines.map((line) => {
                const suggestion = line.status === 'FOR_REVIEW' ? suggestionFor(line) : null;
                return (
                  <tr key={line.id} id={`line-${line.id}`} className={`align-top hover:bg-[#F9FBF8] ${sp.line === line.id ? 'bg-[#EFF3ED]' : ''}`}>
                    <td className="px-4 py-2 text-[12px] tabular-nums text-slate-600">{line.txDate.toISOString().slice(0, 10)}</td>
                    <td className="px-4 py-2 text-[11.5px] text-slate-500">{line.bankAccount.bankName}<br /><span className="text-[10.5px] text-slate-400">{line.bankAccount.accountNumber}</span></td>
                    <td className="max-w-[260px] px-4 py-2 text-[12px] text-slate-800">{line.description}</td>
                    <td className="px-4 py-2 font-mono text-[11px] text-slate-500">{line.externalReference ?? '—'}</td>
                    <td className={`num px-4 py-2 text-right text-[12.5px] font-semibold tabular-nums ${line.direction === 'INFLOW' ? 'text-cfo-green' : 'text-slate-900'}`}>
                      {line.direction === 'INFLOW' ? '+' : '−'}₦{money(line.amount).toFixed(2)}
                    </td>
                    <td className="px-4 py-2"><Pill status={line.status} /></td>
                    <td className="px-4 py-2">
                      {line.status === 'FOR_REVIEW' && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {suggestion ? (
                            <>
                              <MatchFeedLineButton feedLineId={line.id} bankTransactionId={suggestion.txId} confidencePct={suggestion.confidence} />
                              <span className="max-w-[160px] truncate text-[10.5px] text-slate-400">{suggestion.label}</span>
                            </>
                          ) : null}
                          <CategorizeFeedLineDrawer feedLineId={line.id} description={line.description} direction={line.direction} amount={money(line.amount).toFixed(2)} accounts={accountsList} taxCodes={taxList} />
                          <TransferDrawer feedLineId={line.id} banks={bankOptions} />
                          <ExcludeFeedLineButton feedLineId={line.id} />
                        </div>
                      )}
                      {line.status === 'CATEGORIZED' && <UndoCategorizeButton feedLineId={line.id} />}
                      {line.status === 'MATCHED' && <span className="text-[11px] text-slate-400">matched to ERP transaction</span>}
                      {line.status === 'EXCLUDED' && <span className="text-[11px] text-slate-400">{line.excludedReason ?? 'excluded'}</span>}
                    </td>
                  </tr>
                );
              })}
              {feedLines.length === 0 && (
                <tr><td colSpan={7} className="px-4 py-10 text-center text-[12.5px] text-slate-400">No statement lines in this state. Import a CSV to start the review.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {rules.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <header className="border-b border-slate-200 px-4 py-2.5">
            <h2 className="text-[13px] font-bold text-[#111C09]">Active matching rules</h2>
          </header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                  {['Priority', 'Rule', 'Mode', 'Pattern', 'Action'].map((h) => (
                    <th key={h} className="px-4 py-2 text-left text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rules.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-2 text-[12px] tabular-nums text-slate-500">{r.priority}</td>
                    <td className="px-4 py-2 text-[12px] font-semibold text-slate-800">{r.ruleName}</td>
                    <td className="px-4 py-2 text-[11.5px] text-slate-500">{r.matchMode.replaceAll('_', ' ')}</td>
                    <td className="px-4 py-2 font-mono text-[11.5px] text-slate-600">{r.matchPattern}</td>
                    <td className="px-4 py-2 text-[11.5px] text-slate-500">{r.actionType.replaceAll('_', ' ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
