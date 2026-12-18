import type { Metadata } from 'next';
import Link from 'next/link';

import PageHeader from '@/components/ui/PageHeader';
import BankStatementImportDrawer from '@/components/accounting/BankStatementImportDrawer';
import {
  BatchAcceptMatchesButton,
  NewBankRuleDrawer,
  RescanSuggestionsButton,
  type GlAccountOption,
  type TaxCodeOption,
} from '@/components/accounting/AccountingDrawers';
import BankFeedWorkbench from '@/components/accounting/BankFeedWorkbench';
import { requireAccountingOrRedirect } from '@/lib/session';
import { db } from '@/lib/db';
import { money } from '@/lib/money';
import { suggestCategorisations, suggestMatchesForFeedLines, type SmartCategorisationProposal, type StatementLineSuggestion } from '@/services/accounting/bank-feed-engine';

export const metadata: Metadata = { title: 'Bank Feeds' };

function naira(v: string): string {
  return `₦${Number(v).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const TAB_KEYS = ['FOR_REVIEW', 'MATCHED', 'CATEGORIZED', 'EXCLUDED'] as const;
type TabKey = (typeof TAB_KEYS)[number];

/**
 * `/accounting/bank-feeds` — the Statement-Centric Accounting & Audit-Tracing
 * Engine.
 *
 * Every bank statement line ("statement row") is the spine of its money:
 *   · the import batch records the file, its hash, the sheet, the header row,
 *     the date order, the mapping and the closing-balance anchor;
 *   · the line carries an immutable trace code `STM-YYMM-••••-••••-•••••`,
 *     the exact Excel row it was read from, its debit/credit split and its
 *     running-balance delta;
 *   · resolving it (categorise / settle a sub-ledger voucher / pair a transfer)
 *     writes a balanced journal through the posting engine and stamps BOTH
 *     that journal and its allocations with the line's id, so the ledger can
 *     be read from either end — statement → journal, journal → statement.
 *
 * The page itself is a thin data loader; the interactive part (tabs, filters,
 * inline 4-mode triage, bulk bar, keyboard) lives in `BankFeedWorkbench`.
 */
export default async function BankFeedsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; line?: string; q?: string; import?: string; account?: string; filter?: string }>;
}) {
  await requireAccountingOrRedirect();
  const sp = await searchParams;
  const tab: TabKey = (TAB_KEYS as readonly string[]).includes(sp.status ?? '') ? (sp.status as TabKey) : 'FOR_REVIEW';
  const accountFilter = (sp.account ?? '').trim().slice(0, 60);
  const query = (sp.q ?? '').trim().slice(0, 80);

  const [banksAll, accounts, taxCodes, imports, rules, suppliers, customers, farmSites] = await Promise.all([
    db.bankAccount.findMany({
      where: { isActive: true },
      orderBy: { bankName: 'asc' },
      select: { id: true, bankName: true, accountName: true, accountNumber: true, currency: true, lastStatementBalance: true, lastStatementDate: true },
    }),
    db.glAccount.findMany({ where: { isActive: true }, orderBy: { accountCode: 'asc' }, select: { id: true, accountCode: true, name: true, accountType: true, isControlAccount: true } }),
    db.taxCode.findMany({ where: { isActive: true }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, taxKind: true, ratePct: true } }),
    db.bankStatementImport.findMany({
      orderBy: { createdAt: 'desc' },
      take: 12,
      include: { bankAccount: { select: { id: true, bankName: true, accountNumber: true } } },
    }),
    db.bankFeedRule.findMany({ where: { isActive: true }, orderBy: { priority: 'asc' }, take: 20, select: { id: true, ruleName: true, matchMode: true, matchPattern: true, priority: true, actionType: true } }),
    db.supplier.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, take: 400, select: { id: true, name: true } }),
    db.customer.findMany({ where: { isActive: true }, orderBy: { buyerName: 'asc' }, take: 400, select: { id: true, buyerName: true, companyName: true } }),
    db.farmSite.findMany({ orderBy: { name: 'asc' }, take: 100, select: { id: true, name: true, siteCode: true } }),
  ]);

  const bankOptions = banksAll.map((b) => ({ id: b.id, label: `${b.bankName} · ${b.accountName} · ${b.accountNumber}` }));
  const accountsList: GlAccountOption[] = accounts.map((a) => ({ id: a.id, accountCode: a.accountCode, name: a.name, accountType: a.accountType, isControlAccount: a.isControlAccount }));
  const taxList: TaxCodeOption[] = taxCodes.map((t) => ({ id: t.id, code: t.code, name: t.name, taxKind: t.taxKind, ratePct: String(t.ratePct) }));

  // ---- per-account coverage card data -------------------------------------
  const [lineGroups, unresolvedByAccount, resolvedByAccount, breakAccounts] = await Promise.all([
    db.bankStatementFeedLine.groupBy({ by: ['bankAccountId', 'status'], _count: { _all: true }, _sum: { amount: true } }),
    db.bankStatementFeedLine.groupBy({ by: ['bankAccountId'], where: { status: 'FOR_REVIEW' }, _count: { _all: true } }),
    db.bankStatementFeedLine.groupBy({ by: ['bankAccountId'], where: { status: { in: ['MATCHED', 'CATEGORIZED'] } }, _count: { _all: true } }),
    db.bankStatementFeedLine.groupBy({ by: ['bankAccountId'], where: { balanceCheckDelta: { not: '0' } }, _count: { _all: true } }),
  ]);
  const totalBy = new Map<string, number>();
  for (const g of lineGroups) totalBy.set(g.bankAccountId, (totalBy.get(g.bankAccountId) ?? 0) + g._count._all);
  const unresolvedMap = new Map(unresolvedByAccount.map((g) => [g.bankAccountId, g._count._all]));
  const resolvedMap = new Map(resolvedByAccount.map((g) => [g.bankAccountId, g._count._all]));
  const breaksMap = new Map(breakAccounts.map((g) => [g.bankAccountId, g._count._all]));

  const accountCards = banksAll
    .map((b) => {
      const total = totalBy.get(b.id) ?? 0;
      return {
        id: b.id,
        bankName: b.bankName,
        accountName: b.accountName,
        accountNumber: b.accountNumber,
        currency: b.currency,
        lastStatementBalance: b.lastStatementBalance ? money(b.lastStatementBalance).toFixed(2) : null,
        lastStatementDate: b.lastStatementDate ? b.lastStatementDate.toISOString().slice(0, 10) : null,
        lines: total,
        unresolved: unresolvedMap.get(b.id) ?? 0,
        resolved: resolvedMap.get(b.id) ?? 0,
        breaks: breaksMap.get(b.id) ?? 0,
      };
    })
    .sort((a, b) => Number(b.unresolved > 0) - Number(a.unresolved > 0) || Number(b.lines > 0) - Number(a.lines > 0) || a.bankName.localeCompare(b.bankName));

  // ---- the lines themselves ------------------------------------------------
  const feedLines = await db.bankStatementFeedLine.findMany({
    where: {
      status: tab,
      ...(accountFilter ? { bankAccountId: accountFilter } : {}),
      ...(query
        ? {
            OR: [
              { description: { contains: query, mode: 'insensitive' as const } },
              { externalReference: { contains: query, mode: 'insensitive' as const } },
              { traceCode: { contains: query, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    },
    orderBy: [{ txDate: 'desc' }, { excelRowNumber: 'asc' }],
    take: 300,
    include: {
      bankAccount: { select: { bankName: true, accountNumber: true, currency: true } },
      matchedBankTx: { select: { txRef: true, description: true, sourceType: true } },
      postedJournalEntry: { select: { entryRef: true, memo: true } },
      appliedRule: { select: { ruleName: true } },
      importBatch: { select: { importRef: true, fileName: true, statementToDate: true } },
      allocations: {
        orderBy: { lineNo: 'asc' },
        select: {
          id: true, lineNo: true, amountNgn: true, taxAmountNgn: true,
          division: true, memo: true,
          account: { select: { accountCode: true, name: true } },
          linkedEntityType: true, linkedEntityId: true,
          supplier: { select: { name: true } },
          customer: { select: { buyerName: true } },
        },
      },
    },
  });

  // ---- suggestions (tier 1–4), computed live against the whole book --------
  const suggestions = tab === 'FOR_REVIEW'
    ? await suggestMatchesForFeedLines(
        feedLines.map((l) => ({
          id: l.id, bankAccountId: l.bankAccountId, txDate: l.txDate, direction: l.direction,
          amount: l.amount, externalReference: l.externalReference, description: l.description,
        })),
      )
    : new Map<string, StatementLineSuggestion[]>();

  // ---- smart categorisation (narration → GL account), offered per line -----
  const smartCats = tab === 'FOR_REVIEW'
    ? await suggestCategorisations(
        feedLines.map((l) => ({
          id: l.id, bankAccountId: l.bankAccountId, txDate: l.txDate, direction: l.direction,
          amount: l.amount, externalReference: l.externalReference, description: l.description,
        })),
      )
    : new Map<string, SmartCategorisationProposal>();

  const tallyByTab: Record<TabKey, number> = { FOR_REVIEW: 0, MATCHED: 0, CATEGORIZED: 0, EXCLUDED: 0 };
  for (const g of lineGroups) {
    if ((TAB_KEYS as readonly string[]).includes(g.status)) tallyByTab[g.status as TabKey] += g._count._all;
  }

  // Payload for the client workbench — plain, serialisable, no Decimal objects.
  const lineRows = feedLines.map((l) => ({
    id: l.id,
    traceCode: l.traceCode,
    excelRowNumber: l.excelRowNumber,
    txDate: l.txDate.toISOString().slice(0, 10),
    valueDate: l.valueDate ? l.valueDate.toISOString().slice(0, 10) : null,
    description: l.description,
    rawNarration: l.rawNarration,
    rawDateText: l.rawDateText,
    reference: l.externalReference,
    direction: l.direction as 'INFLOW' | 'OUTFLOW',
    amount: money(l.amount).toFixed(2),
    debitAmount: money(l.debitAmount).toFixed(2),
    creditAmount: money(l.creditAmount).toFixed(2),
    runningBalance: l.runningStatementBalance ? money(l.runningStatementBalance).toFixed(2) : null,
    balanceCheckDelta: money(l.balanceCheckDelta).toFixed(2),
    status: l.status as TabKey,
    resolutionMode: l.resolutionMode,
    bankAccountId: l.bankAccountId,
    bankName: l.bankAccount.bankName,
    bankAccountNumber: l.bankAccount.accountNumber,
    bankCurrency: l.bankAccount.currency,
    importId: l.importId,
    importRef: l.importBatch.importRef,
    importFile: l.importBatch.fileName,
    matchedTxRef: l.matchedBankTx?.txRef ?? null,
    matchedTxDescription: l.matchedBankTx?.description ?? null,
    journalRef: l.postedJournalEntry?.entryRef ?? null,
    appliedRuleName: l.appliedRule?.ruleName ?? null,
    excludedReason: l.excludedReason,
    suggestionConfidence: l.matchConfidencePct,
    allocatedTotal: l.allocations.reduce((s, a) => s + Number(money(a.amountNgn).toFixed(2)), 0).toFixed(2),
    allocations: l.allocations.map((a) => {
      const tax = money(a.taxAmountNgn).toFixed(2);
      const gross = money(a.amountNgn).toFixed(2);
      return {
        lineNo: a.lineNo,
        accountCode: a.account.accountCode,
        accountName: a.account.name,
        amountNgn: gross,
        taxAmountNgn: tax,
        netNgn: money(Number(gross) - Number(tax)).toFixed(2),
        division: String(a.division),
        memo: a.memo,
        partyName: a.supplier?.name ?? a.customer?.buyerName ?? null,
        linkedEntityType: a.linkedEntityType,
      };
    }),
    suggestions: (suggestions.get(l.id) ?? []).map((s) => ({ ...s })),
    smartCat: (() => {
      const c = smartCats.get(l.id);
      return c ? { glCode: c.glCode, accountId: c.accountId, accountName: c.accountName, confidencePct: c.confidencePct, basis: c.basis, reason: c.reason, taxCodeId: c.taxCodeId ?? null, ruleName: c.ruleName ?? null } : null;
    })(),
  }));

  // ---- per-account reconciliation prefill (latest import per account) ------
  const latestImportByAccount = new Map<string, (typeof imports)[number]>();
  for (const im of imports) if (!latestImportByAccount.has(im.bankAccountId)) latestImportByAccount.set(im.bankAccountId, im);

  const totalLines = TAB_KEYS.reduce((s, k) => s + tallyByTab[k], 0);
  const totalReview = tallyByTab.FOR_REVIEW;
  const totalBreaks = breaksMap.size > 0 ? [...breaksMap.values()].reduce((s, n) => s + n, 0) : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · Banking · Statement-centric"
        title="Bank Feeds"
        description="Every bank statement line is the spine of its money. Upload the Excel statement your bank issued, confirm how its columns were read, and trace any ledger entry straight back to the exact Excel row that produced it."
        actions={
          <>
            <RescanSuggestionsButton />
            <NewBankRuleDrawer accounts={accountsList} taxCodes={taxList} />
          </>
        }
        primaryAction={<BankStatementImportDrawer banks={bankOptions} />}
      />

      {/* ---- hub coverage: the accounts, their statement anchors & progress ---- */}
      <section aria-label="Statement coverage by bank account" className="space-y-2">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-[13px] font-bold text-cfo-ink">Statement coverage</h2>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              {totalLines === 0
                ? 'No statement has been imported yet — upload the first one to start the ledger trail.'
                : `${totalLines} statement line${totalLines === 1 ? '' : 's'} across ${accountCards.filter((c) => c.lines > 0).length} account${accountCards.filter((c) => c.lines > 0).length === 1 ? '' : 's'} · ${totalReview} still in review${totalBreaks > 0 ? ` · ${totalBreaks} balance break${totalBreaks === 1 ? '' : 's'}` : ''}`}
            </p>
          </div>
          {accountFilter && (
            <Link href={`/accounting/bank-feeds?status=${tab}`} className="text-[11px] font-semibold text-cfo-green hover:underline">
              Clear account filter
            </Link>
          )}
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
          {accountCards.map((c) => {
            const active = accountFilter === c.id;
            const progress = c.lines === 0 ? 0 : Math.round((c.resolved / c.lines) * 100);
            return (
              <Link
                key={c.id}
                href={`/accounting/bank-feeds?status=FOR_REVIEW&account=${c.id}`}
                className={`group relative overflow-hidden rounded-xl border p-3 transition-all ${
                  active ? 'border-cfo-green bg-white shadow-[0_8px_24px_-14px_rgba(12,136,56,0.5)]' : 'border-cfo-line bg-white hover:border-cfo-line-2 hover:shadow-[0_6px_18px_-14px_rgba(17,28,9,0.35)]'
                }`}
              >
                <span className={`absolute left-0 top-0 h-full w-[3px] ${c.unresolved > 0 ? 'bg-cfo-orange' : c.lines > 0 ? 'bg-cfo-green' : 'bg-cfo-muted/40'}`} aria-hidden />
                <p className="truncate text-[11.5px] font-bold text-cfo-ink">{c.bankName}</p>
                <p className="truncate font-mono text-[10.5px] text-cfo-muted">{c.accountNumber} · {c.currency}</p>
                {c.lastStatementBalance ? (
                  <p className="mt-1.5 font-mono text-[12px] font-bold tabular-nums text-cfo-ink">
                    {naira(c.lastStatementBalance)}
                    <span className="ml-1 font-sans text-[10px] font-normal text-cfo-muted">as at {c.lastStatementDate}</span>
                  </p>
                ) : (
                  <p className="mt-1.5 text-[11px] text-cfo-muted/80">No statement imported</p>
                )}
                <div className="mt-2 flex items-center gap-2">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-cfo-surface-2">
                    <span className="block h-full rounded-full bg-cfo-green" style={{ width: `${progress}%` }} aria-hidden />
                  </div>
                  <span className="font-mono text-[10px] tabular-nums text-cfo-muted">{progress}%</span>
                </div>
                <p className="mt-1 text-[10.5px] text-cfo-muted">
                  {c.lines === 0
                    ? 'no lines'
                    : c.unresolved > 0
                      ? `${c.unresolved} to review · ${c.lines} line${c.lines === 1 ? '' : 's'}`
                      : `${c.resolved} of ${c.lines} resolved`}
                  {c.breaks > 0 && <span className="ml-1 font-bold text-cfo-orange">· {c.breaks} break</span>}
                </p>
              </Link>
            );
          })}
        </div>
      </section>

      <BankFeedWorkbench
        tab={tab}
        query={query}
        accountFilter={accountFilter}
        tally={tallyByTab}
        lines={lineRows}
        accounts={accountsList}
        taxCodes={taxList}
        banks={bankOptions}
        suppliers={suppliers.map((s) => ({ id: s.id, label: s.name }))}
        customers={customers.map((c) => ({ id: c.id, label: c.companyName ? `${c.buyerName} · ${c.companyName}` : c.buyerName }))}
        farmSites={farmSites.map((f) => ({ id: f.id, label: `${f.siteCode} — ${f.name}` }))}
        prefillByAccount={Object.fromEntries(
          [...latestImportByAccount.entries()].map(([accountId, im]) => [
            accountId,
            {
              statementStartDate: im.statementFromDate.toISOString().slice(0, 10),
              statementEndDate: im.statementToDate.toISOString().slice(0, 10),
              statementEndingBalance: im.closingStatementBalance
                ? money(im.closingStatementBalance).toFixed(2)
                : (() => {
                    const c = accountCards.find((x) => x.id === accountId);
                    return c?.lastStatementBalance ?? '';
                  })(),
              importRef: im.importRef,
              fileName: im.fileName,
            },
          ]),
        )}
      />

      {/* ---- import history with lineage columns ---- */}
      <section className="overflow-hidden rounded-xl border border-cfo-line bg-white">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-2.5">
          <div>
            <h2 className="text-[13px] font-bold text-cfo-ink">Import history</h2>
            <p className="mt-0.5 text-[11px] text-cfo-muted">Each upload is fingerprinted and its mapping snapshot kept, so re-uploading an overlapping statement only adds what is new and the file can be re-read identically later.</p>
          </div>
          <span className="text-[11px] text-cfo-muted">{imports.length} most recent</span>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-cfo-line bg-cfo-surface-2">
                {['Batch', 'File', 'Sheet · header row', 'Statement period', 'Balance anchor', 'Imported', 'Skipped', 'Continuity', 'Uploaded'].map((h) => (
                  <th key={h} className={`px-4 py-2 text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted ${h === 'Imported' || h === 'Skipped' ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-cfo-line/70">
              {imports.map((im) => (
                <tr key={im.id} className="hover:bg-cfo-surface-2/50">
                  <td className="px-4 py-2 font-mono text-[11px] text-cfo-ink">
                    <Link href={`/accounting/bank-feeds?status=FOR_REVIEW&import=${im.id}`} className="text-cfo-green hover:underline">{im.importRef}</Link>
                  </td>
                  <td className="max-w-[200px] truncate px-4 py-2 text-[11.5px] text-cfo-ink" title={im.fileName}>{im.fileName}</td>
                  <td className="px-4 py-2 text-[11px] text-cfo-muted">
                    <span className="font-mono">{im.sheetName ?? '—'}</span>
                    <span className="ml-1 font-mono text-cfo-muted/70">row {im.detectedHeaderRow}</span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2 font-mono text-[11px] text-cfo-muted">
                    {im.statementFromDate.toISOString().slice(0, 10)} → {im.statementToDate.toISOString().slice(0, 10)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2 text-right font-mono text-[11px] tabular-nums text-cfo-ink">
                    {im.closingStatementBalance ? naira(money(im.closingStatementBalance).toFixed(2)) : '—'}
                  </td>
                  <td className="px-4 py-2 text-right font-mono text-[11.5px] font-semibold tabular-nums text-cfo-ink">{im.totalRowsImported}</td>
                  <td className="px-4 py-2 text-right font-mono text-[11.5px] tabular-nums text-cfo-muted">{im.duplicateRowsSkipped}</td>
                  <td className="px-4 py-2 text-[11px]">
                    {im.balanceContinuityPassed ? (
                      <span className="font-semibold text-cfo-green">proved</span>
                    ) : (
                      <span className="font-semibold text-cfo-orange" title={im.continuityWarningNotes ?? undefined}>breaks</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2 font-mono text-[11px] text-cfo-muted">{im.createdAt.toISOString().slice(0, 16).replace('T', ' ')}</td>
                </tr>
              ))}
              {imports.length === 0 && (
                <tr><td colSpan={9} className="px-4 py-8 text-center text-[12px] text-cfo-muted">No statement has been imported yet.</td></tr>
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

      {/* Batch accept lives in the workbench; keep the button reachable from the header also. */}
      <div className="hidden"><BatchAcceptMatchesButton /></div>
    </div>
  );
}
