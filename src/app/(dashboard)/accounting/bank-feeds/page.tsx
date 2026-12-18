import type { Metadata } from 'next';
import Link from 'next/link';

import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import BankStatementImportDrawer from '@/components/accounting/BankStatementImportDrawer';
import {
  BatchAcceptMatchesButton,
  CategorizeFeedLineDrawer,
  ExcludeFeedLineButton,
  MatchFeedLineButton,
  NewBankRuleDrawer,
  RescanSuggestionsButton,
  TransferDrawer,
  UndoCategorizeButton,
  type GlAccountOption,
  type TaxCodeOption,
} from '@/components/accounting/AccountingDrawers';
import { requireAccountingOrRedirect } from '@/lib/session';
import { db } from '@/lib/db';
import { money, toDecimal } from '@/lib/money';
import { suggestMatchForLine } from '@/services/accounting/bank-feed-engine';

export const metadata: Metadata = { title: 'Bank Feeds' };

const STATUSES = ['FOR_REVIEW', 'MATCHED', 'CATEGORIZED', 'EXCLUDED'] as const;
type StatusKey = (typeof STATUSES)[number];

function naira(v: string): string {
  return `₦${Number(v).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * `/accounting/bank-feeds` — statement import, 3-tier matching, categorisation.
 *
 * Every statement line arrives from an Excel or CSV upload, sits in the
 * FOR_REVIEW queue with an evidence-backed match suggestion, and is then either
 * matched to an ERP transaction, categorised into the ledger (single or split),
 * recorded as an inter-bank transfer, or excluded with a reason.
 */
export default async function BankFeedsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; line?: string; q?: string; import?: string }>;
}) {
  await requireAccountingOrRedirect();
  const sp = await searchParams;
  const statusFilter: StatusKey = (STATUSES as readonly string[]).includes(sp.status ?? '') ? (sp.status as StatusKey) : 'FOR_REVIEW';
  const query = (sp.q ?? '').trim().slice(0, 80);
  const importFilter = (sp.import ?? '').trim().slice(0, 60);

  const [banks, accounts, taxCodes, feedLines, rules, counts, imports, openTransactions] = await Promise.all([
    db.bankAccount.findMany({ where: { isActive: true }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, accountName: true, accountNumber: true, currency: true } }),
    db.glAccount.findMany({ where: { isActive: true }, orderBy: { accountCode: 'asc' }, select: { id: true, accountCode: true, name: true, accountType: true, isControlAccount: true } }),
    db.taxCode.findMany({ where: { isActive: true }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, taxKind: true, ratePct: true } }),
    db.bankStatementFeedLine.findMany({
      where: {
        status: statusFilter as never,
        ...(importFilter ? { importId: importFilter } : {}),
        ...(query
          ? {
              OR: [
                { description: { contains: query, mode: 'insensitive' as const } },
                { externalReference: { contains: query, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: [{ txDate: 'desc' }, { createdAt: 'desc' }],
      take: 200,
      include: {
        bankAccount: { select: { bankName: true, accountNumber: true } },
        matchedBankTx: { select: { txRef: true, description: true, sourceType: true } },
        postedJournalEntry: { select: { entryRef: true } },
        appliedRule: { select: { ruleName: true } },
        importBatch: { select: { importRef: true, fileName: true } },
      },
    }),
    db.bankFeedRule.findMany({ where: { isActive: true }, orderBy: { priority: 'asc' }, take: 20, select: { id: true, ruleName: true, matchMode: true, matchPattern: true, priority: true, actionType: true } }),
    db.bankStatementFeedLine.groupBy({ by: ['status'], _count: { _all: true } }),
    db.bankStatementImport.findMany({
      orderBy: { createdAt: 'desc' },
      take: 8,
      include: { bankAccount: { select: { bankName: true } } },
    }),
    db.bankTransaction.count({ where: { reconcileStatus: { in: ['UNRECONCILED', 'CLEARED'] } } }),
  ]);

  const countOf = (s: string): number => counts.find((c) => c.status === s)?._count._all ?? 0;
  const totalLines = counts.reduce((s, c) => s + c._count._all, 0);

  const bankOptions = banks.map((b) => ({ id: b.id, label: `${b.bankName} · ${b.accountName} · ${b.accountNumber}` }));
  const accountsList: GlAccountOption[] = accounts.map((a) => ({ id: a.id, accountCode: a.accountCode, name: a.name, accountType: a.accountType, isControlAccount: a.isControlAccount }));
  const taxList: TaxCodeOption[] = taxCodes.map((t) => ({ id: t.id, code: t.code, name: t.name, taxKind: t.taxKind, ratePct: String(t.ratePct) }));

  // Suggestions are computed server-side against the live bank-transaction
  // book: ±7 day window on the line's own account and direction, never a
  // transaction another line has already claimed. The stored suggestion (from
  // the import scan) wins when present so the page and the batch accept agree.
  const suggestions = new Map<string, Awaited<ReturnType<typeof suggestMatchForLine>>>();
  if (statusFilter === 'FOR_REVIEW') {
    const unscored = feedLines.filter((l) => !l.suggestedBankTxId);
    await Promise.all(
      unscored.map(async (line) => {
        suggestions.set(line.id, await suggestMatchForLine(line));
      }),
    );
  }

  const matchedCount = feedLines.filter((l) => l.matchedBankTx).length;
  const suggestedLines = feedLines.filter((l) => l.suggestedBankTxId || suggestions.get(l.id));
  const highConfidence = suggestedLines.filter((l) => (l.matchConfidencePct ?? suggestions.get(l.id)?.confidencePct ?? 0) >= 90).length;

  const statusMeta: Array<{ key: StatusKey; label: string; tone: string; accent: string }> = [
    { key: 'FOR_REVIEW', label: 'For review', tone: 'text-cfo-ink', accent: 'bg-cfo-orange' },
    { key: 'MATCHED', label: 'Matched', tone: 'text-cfo-ink', accent: 'bg-cfo-green' },
    { key: 'CATEGORIZED', label: 'Categorized', tone: 'text-cfo-ink', accent: 'bg-cfo-navy' },
    { key: 'EXCLUDED', label: 'Excluded', tone: 'text-cfo-ink', accent: 'bg-cfo-muted' },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · Banking"
        title="Bank Feeds"
        description="Upload the Excel or CSV statement your bank issued. Pluck Agro reads the header, maps the columns, flags unreadable rows, and suggests the ERP match for each line."
        actions={
          <>
            <RescanSuggestionsButton />
            <NewBankRuleDrawer accounts={accountsList} taxCodes={taxList} />
          </>
        }
        primaryAction={<BankStatementImportDrawer banks={bankOptions} />}
      />

      {/* ---- status tiles ---- */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {statusMeta.map((s) => {
          const active = statusFilter === s.key;
          return (
            <Link
              key={s.key}
              href={`/accounting/bank-feeds?status=${s.key}`}
              className={`group relative overflow-hidden rounded-xl border p-3.5 transition-all ${
                active ? 'border-cfo-green bg-white shadow-[0_8px_24px_-14px_rgba(12,136,56,0.5)]' : 'border-cfo-line bg-white hover:border-cfo-line-2 hover:shadow-[0_6px_18px_-14px_rgba(17,28,9,0.35)]'
              }`}
            >
              <span className={`absolute left-0 top-0 h-full w-[3px] ${s.accent} opacity-80`} aria-hidden />
              <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-muted">{s.label}</p>
              <div className="mt-1 flex items-baseline justify-between">
                <p className={`text-[22px] font-bold tabular-nums ${s.tone}`}>{countOf(s.key)}</p>
                {s.key === 'FOR_REVIEW' && highConfidence > 0 && (
                  <span className="inline-flex items-center rounded-full bg-cfo-green-soft px-2 py-0.5 text-[10px] font-bold text-cfo-green">
                    {highConfidence} ready to match
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-[10.5px] text-cfo-muted">
                {active ? 'Showing these lines below' : totalLines > 0 ? `${totalLines > 0 ? Math.round((countOf(s.key) / totalLines) * 100) : 0}% of all lines` : 'No lines yet'}
              </p>
            </Link>
          );
        })}
      </section>

      {/* ---- review queue ---- */}
      <section className="overflow-hidden rounded-xl border border-cfo-line bg-white">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-cfo-line px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-[13px] font-bold text-cfo-ink">
              Statement lines — {statusFilter.replaceAll('_', ' ').toLowerCase()}
            </h2>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              {feedLines.length} line{feedLines.length === 1 ? '' : 's'} shown
              {query ? <> matching “<strong className="text-cfo-ink">{query}</strong>”</> : null}
              {statusFilter === 'FOR_REVIEW' && openTransactions > 0 ? <> · {openTransactions} open ERP bank transaction{openTransactions === 1 ? '' : 's'} available to match</> : null}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <form action="/accounting/bank-feeds" method="get" className="flex items-center gap-1.5">
              <input type="hidden" name="status" value={statusFilter} />
              <input
                type="search"
                name="q"
                defaultValue={query}
                placeholder="Search description or reference…"
                className="h-8 w-[210px] rounded-lg border border-cfo-line bg-white px-2.5 text-[12px] text-cfo-ink placeholder:text-cfo-muted/60 focus:border-cfo-green focus:outline-none focus:ring-2 focus:ring-cfo-green/15"
              />
              <button type="submit" className="inline-flex h-8 items-center rounded-lg border border-cfo-line bg-white px-2.5 text-[11.5px] font-semibold text-cfo-ink hover:bg-cfo-surface-2">Search</button>
              {query && (
                <Link href={`/accounting/bank-feeds?status=${statusFilter}`} className="inline-flex h-8 items-center rounded-lg px-2 text-[11.5px] font-semibold text-cfo-muted hover:text-cfo-ink">Clear</Link>
              )}
            </form>
            {statusFilter === 'FOR_REVIEW' && <BatchAcceptMatchesButton />}
          </div>
        </header>

        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-cfo-line bg-cfo-surface-2">
                {['Date', 'Bank account', 'Description', 'Reference', 'Amount', 'Status', 'Match / classification'].map((h) => (
                  <th key={h} className={`px-4 py-2 text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted ${h === 'Amount' ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-cfo-line/70">
              {feedLines.map((line) => {
                const live = suggestions.get(line.id) ?? null;
                const confidence = line.matchConfidencePct ?? live?.confidencePct ?? null;
                const suggestedTx = line.suggestedBankTxId ?? live?.bankTransactionId ?? null;
                const suggestionLabel = line.suggestedBankTxId
                  ? (line.matchedBankTx?.txRef ?? 'ERP transaction')
                  : live ? `${live.txRef} · ${live.txDate} · ${live.reason}` : null;
                const highlighted = sp.line === line.id;
                return (
                  <tr key={line.id} id={`line-${line.id}`} className={`align-top transition-colors hover:bg-cfo-surface-2/50 ${highlighted ? 'bg-cfo-green-soft/60' : ''}`}>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11.5px] tabular-nums text-cfo-muted">{line.txDate.toISOString().slice(0, 10)}</td>
                    <td className="px-4 py-2.5 text-[11.5px] text-cfo-ink">
                      {line.bankAccount.bankName}
                      <br /><span className="font-mono text-[10.5px] text-cfo-muted">{line.bankAccount.accountNumber}</span>
                    </td>
                    <td className="max-w-[260px] px-4 py-2.5 text-[12px] leading-snug text-cfo-ink">
                      <span className="line-clamp-2">{line.description}</span>
                      {line.appliedRule && <span className="mt-1 inline-flex rounded-full bg-cfo-surface-2 px-1.5 py-0.5 text-[9.5px] font-semibold text-cfo-muted">rule: {line.appliedRule.ruleName}</span>}
                    </td>
                    <td className="max-w-[120px] truncate px-4 py-2.5 font-mono text-[11px] text-cfo-muted" title={line.externalReference ?? undefined}>{line.externalReference ?? '—'}</td>
                    <td className={`whitespace-nowrap px-4 py-2.5 text-right font-mono text-[12.5px] font-semibold tabular-nums ${line.direction === 'INFLOW' ? 'text-cfo-green' : 'text-cfo-ink'}`}>
                      {line.direction === 'INFLOW' ? '+' : '−'}{naira(money(line.amount).toFixed(2))}
                    </td>
                    <td className="px-4 py-2.5">
                      <Pill status={line.status} />
                      {line.status === 'FOR_REVIEW' && confidence !== null && (
                        <p className="mt-1 font-mono text-[10px] text-cfo-muted">{confidence}% confidence</p>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      {line.status === 'FOR_REVIEW' && (
                        <div className="space-y-1.5">
                          <div className="flex flex-nowrap items-center gap-1.5">
                            {suggestedTx && (
                              <MatchFeedLineButton feedLineId={line.id} bankTransactionId={suggestedTx} confidencePct={confidence ?? 0} />
                            )}
                            <CategorizeFeedLineDrawer feedLineId={line.id} description={line.description} direction={line.direction} amount={money(line.amount).toFixed(2)} accounts={accountsList} taxCodes={taxList} />
                            <TransferDrawer feedLineId={line.id} banks={bankOptions} />
                            <ExcludeFeedLineButton feedLineId={line.id} />
                          </div>
                          {suggestionLabel ? (
                            <p className="max-w-[260px] truncate text-[10.5px] text-cfo-muted" title={suggestionLabel}>
                              {suggestionLabel}
                            </p>
                          ) : (
                            <p className="text-[10.5px] text-cfo-muted/80">
                              {openTransactions === 0
                                ? 'No open ERP bank transactions to match against — categorise instead'
                                : 'No ERP transaction matches this line — categorise or exclude'}
                            </p>
                          )}
                        </div>
                      )}
                      {line.status === 'MATCHED' && (
                        <div className="text-[11px] text-cfo-muted">
                          <span className="font-semibold text-cfo-ink">{line.matchedBankTx?.txRef ?? 'ERP transaction'}</span>
                          {line.matchedBankTx?.description && <span className="block truncate max-w-[260px]" title={line.matchedBankTx.description}>{line.matchedBankTx.description}</span>}
                        </div>
                      )}
                      {line.status === 'CATEGORIZED' && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {line.postedJournalEntry && <span className="font-mono text-[11px] text-cfo-ink">{line.postedJournalEntry.entryRef}</span>}
                          <UndoCategorizeButton feedLineId={line.id} />
                        </div>
                      )}
                      {line.status === 'EXCLUDED' && <span className="text-[11px] text-cfo-muted">{line.excludedReason ?? 'excluded'}</span>}
                    </td>
                  </tr>
                );
              })}
              {feedLines.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center">
                    <p className="text-[13px] font-semibold text-cfo-ink">
                      {query ? 'No statement lines match that search.' : statusFilter === 'FOR_REVIEW' ? 'No lines waiting for review.' : `No ${statusFilter.replaceAll('_', ' ').toLowerCase()} lines yet.`}
                    </p>
                    <p className="mt-1 text-[12px] text-cfo-muted">
                      {statusFilter === 'FOR_REVIEW' ? 'Use “Import statement” above to upload an Excel or CSV bank statement.' : 'Switch to another status tile to see its lines.'}
                    </p>
                  </td>
                </tr>
              )}
            </tbody>
            {feedLines.length > 0 && (
              <tfoot>
                <tr className="border-t border-cfo-line bg-cfo-surface-2/70">
                  <td colSpan={4} className="px-4 py-2 text-[11px] font-semibold text-cfo-muted">Total shown ({feedLines.length} lines)</td>
                  <td className="px-4 py-2 text-right font-mono text-[12px] font-bold tabular-nums text-cfo-ink">
                    {naira(
                      feedLines
                        .reduce((acc, l) => acc.plus((l.direction === 'INFLOW' ? 1 : -1) * Number(money(l.amount).toFixed(2))), toDecimal(0))
                        .toFixed(2),
                    )}
                  </td>
                  <td colSpan={2} className="px-4 py-2 text-[11px] text-cfo-muted">Net movement of the lines shown</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>

      {/* ---- import history ---- */}
      <section className="overflow-hidden rounded-xl border border-cfo-line bg-white">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-2.5">
          <div>
            <h2 className="text-[13px] font-bold text-cfo-ink">Import history</h2>
            <p className="mt-0.5 text-[11px] text-cfo-muted">Each upload is fingerprinted, so re-uploading an overlapping statement only adds what is new.</p>
          </div>
          <span className="text-[11px] text-cfo-muted">{imports.length} most recent</span>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-cfo-line bg-cfo-surface-2">
                {['Batch', 'File', 'Bank account', 'Statement period', 'Imported', 'Duplicates skipped', 'Uploaded'].map((h) => (
                  <th key={h} className={`px-4 py-2 text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted ${h === 'Imported' || h === 'Duplicates skipped' ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-cfo-line/70">
              {imports.map((im) => (
                <tr key={im.id} className="hover:bg-cfo-surface-2/50">
                  <td className="px-4 py-2 font-mono text-[11px] text-cfo-ink">
                    <Link href={`/accounting/bank-feeds?status=FOR_REVIEW&import=${im.id}`} className="text-cfo-green hover:underline">{im.importRef}</Link>
                  </td>
                  <td className="max-w-[240px] truncate px-4 py-2 text-[11.5px] text-cfo-ink" title={im.fileName}>{im.fileName}</td>
                  <td className="px-4 py-2 text-[11.5px] text-cfo-muted">{im.bankAccount.bankName}</td>
                  <td className="whitespace-nowrap px-4 py-2 font-mono text-[11px] text-cfo-muted">
                    {im.statementFromDate.toISOString().slice(0, 10)} → {im.statementToDate.toISOString().slice(0, 10)}
                  </td>
                  <td className="px-4 py-2 text-right font-mono text-[11.5px] font-semibold tabular-nums text-cfo-ink">{im.totalRowsImported}</td>
                  <td className="px-4 py-2 text-right font-mono text-[11.5px] tabular-nums text-cfo-muted">{im.duplicateRowsSkipped}</td>
                  <td className="whitespace-nowrap px-4 py-2 font-mono text-[11px] text-cfo-muted">{im.createdAt.toISOString().slice(0, 16).replace('T', ' ')}</td>
                </tr>
              ))}
              {imports.length === 0 && (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-[12px] text-cfo-muted">No statement has been imported yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ---- rules ---- */}
      {rules.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-cfo-line bg-white">
          <header className="border-b border-cfo-line px-4 py-2.5">
            <h2 className="text-[13px] font-bold text-cfo-ink">Active matching rules</h2>
            <p className="mt-0.5 text-[11px] text-cfo-muted">Rules run in priority order and propose a category for recurring lines (bank charges, VAT on charges, transfers).</p>
          </header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full">
              <thead>
                <tr className="border-b border-cfo-line bg-cfo-surface-2">
                  {['Priority', 'Rule', 'Mode', 'Pattern', 'Action'].map((h) => (
                    <th key={h} className="px-4 py-2 text-left text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-cfo-line/70">
                {rules.map((r) => (
                  <tr key={r.id} className="hover:bg-cfo-surface-2/50">
                    <td className="px-4 py-2 font-mono text-[11.5px] tabular-nums text-cfo-muted">{r.priority}</td>
                    <td className="px-4 py-2 text-[12px] font-semibold text-cfo-ink">{r.ruleName}</td>
                    <td className="px-4 py-2 text-[11.5px] text-cfo-muted">{r.matchMode.replaceAll('_', ' ')}</td>
                    <td className="px-4 py-2 font-mono text-[11.5px] text-cfo-ink">{r.matchPattern}</td>
                    <td className="px-4 py-2 text-[11.5px] text-cfo-muted">{r.actionType.replaceAll('_', ' ')}</td>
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
