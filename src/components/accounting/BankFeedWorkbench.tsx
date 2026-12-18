'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import {
  BsArrowCounterclockwise, BsCheck2Circle, BsChevronRight, BsDashCircle, BsThreeDots, BsLightningChargeFill, BsXCircle,
} from 'react-icons/bs';

import {
  categorizeFeedLineAction,
  categoriseSmartAction,
  excludeFeedLineAction,
  matchFeedLineAction,
  matchSubLedgerAction,
  recordStatementTransferAction,
  undoStatementResolutionAction,
  type AccountingActionState,
} from '@/actions/accounting';
import type { GlAccountOption, TaxCodeOption } from '@/components/accounting/AccountingDrawers';
import StatementTraceDrawer from '@/components/accounting/StatementTraceDrawer';

export interface BarLineAllocation {
  lineNo: number; accountCode: string; accountName: string;
  amountNgn: string; taxAmountNgn: string; netNgn: string;
  division: string; memo: string | null; partyName: string | null;
  linkedEntityType: string | null;
}
export interface BarSuggestion {
  action: string; tier: 1 | 2 | 3 | 4; confidencePct: number; targetId: string;
  label: string; detail: string; reason: string; amount?: string;
}
export interface BarLine {
  id: string;
  traceCode: string | null;
  excelRowNumber: number;
  txDate: string;
  valueDate: string | null;
  description: string;
  rawNarration: string;
  rawDateText: string | null;
  reference: string | null;
  direction: 'INFLOW' | 'OUTFLOW';
  amount: string;
  debitAmount: string;
  creditAmount: string;
  runningBalance: string | null;
  balanceCheckDelta: string;
  status: 'FOR_REVIEW' | 'MATCHED' | 'CATEGORIZED' | 'EXCLUDED';
  resolutionMode: string | null;
  bankAccountId: string;
  bankName: string;
  bankAccountNumber: string;
  bankCurrency: string;
  importId: string;
  importRef: string;
  importFile: string;
  matchedTxRef: string | null;
  matchedTxDescription: string | null;
  journalRef: string | null;
  appliedRuleName: string | null;
  excludedReason: string | null;
  suggestionConfidence: number | null;
  allocatedTotal: string;
  allocations: BarLineAllocation[];
  suggestions: BarSuggestion[];
  smartCat: BarSmartCat | null;
}
export interface BarSmartCat {
  glCode: string; accountId: string; accountName: string; confidencePct: number;
  basis: 'RULE' | 'PLAYBOOK'; reason: string; taxCodeId?: string | null; ruleName?: string | null;
}
export interface Prefill {
  statementStartDate: string; statementEndDate: string; statementEndingBalance: string;
  importRef: string; fileName: string;
}

const TABS: Array<{ key: BarLine['status']; label: string; accent: string }> = [
  { key: 'FOR_REVIEW', label: 'For review', accent: 'bg-cfo-orange' },
  { key: 'MATCHED', label: 'Matched', accent: 'bg-cfo-green' },
  { key: 'CATEGORIZED', label: 'Categorized', accent: 'bg-cfo-navy' },
  { key: 'EXCLUDED', label: 'Excluded', accent: 'bg-cfo-muted' },
];

const fmt = (v: string): string =>
  `₦${Number(v).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Small inline form runner so a one-click action can report success/error without a page reload. */
function useActionRunner() {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const run = useCallback(async (key: string, action: (prev: AccountingActionState, fd: FormData) => Promise<AccountingActionState>, fd: FormData) => {
    setPending(key);
    setMessage(null);
    try {
      const res = await action({}, fd);
      if (res.error) setMessage({ kind: 'error', text: res.error });
      else if (res.message) setMessage({ kind: 'ok', text: res.message });
      if (res.ok) startTransition(() => router.refresh());
      return res;
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'That action failed.' });
      return { error: 'failed' } as AccountingActionState;
    } finally {
      setPending(null);
    }
  }, [router]);
  return { run, pending, message, setMessage };
}

export default function BankFeedWorkbench({
  tab, query, accountFilter, tally, lines, accounts, taxCodes, banks, suppliers, customers, farmSites, prefillByAccount,
}: {
  tab: BarLine['status'];
  query: string;
  accountFilter: string;
  tally: Record<BarLine['status'], number>;
  lines: BarLine[];
  accounts: GlAccountOption[];
  taxCodes: TaxCodeOption[];
  banks: Array<{ id: string; label: string }>;
  suppliers: Array<{ id: string; label: string }>;
  customers: Array<{ id: string; label: string }>;
  farmSites: Array<{ id: string; label: string }>;
  prefillByAccount: Record<string, Prefill>;
}) {
  const router = useRouter();
  const search = useSearchParams();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<string | null>(search.get('line'));
  const [traceLine, setTraceLine] = useState<BarLine | null>(null);
  const [cursor, setCursor] = useState(0);
  const [localFilter, setLocalFilter] = useState('');
  const [onlyBreaks, setOnlyBreaks] = useState(false);
  const [onlySuggested, setOnlySuggested] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkAccountId, setBulkAccountId] = useState('');
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const { run, pending, message, setMessage } = useActionRunner();

  // Surface the message the import drawer left in sessionStorage (import count,
  // first trace code, how many lines the automation proposed a match for), then
  // clear it so a refresh does not repeat it.
  useEffect(() => {
    let text: string | null = null;
    try { text = sessionStorage.getItem('bankfeed:toast'); } catch { text = null; }
    if (text) {
      setMessage({ kind: 'ok', text });
      try { sessionStorage.removeItem('bankfeed:toast'); } catch { /* ignore */ }
    }
  }, [setMessage]);

  const visible = useMemo(() => lines.filter((l) => {
    if (onlyBreaks && l.balanceCheckDelta === '0.00') return false;
    if (onlySuggested && !l.suggestions.some((s) => s.confidencePct >= 80)) return false;
    if (localFilter) {
      const q = localFilter.toLowerCase();
      if (!`${l.description} ${l.reference ?? ''} ${l.traceCode ?? ''} ${l.bankName}`.toLowerCase().includes(q)) return false;
    }
    return true;
  }), [lines, onlyBreaks, onlySuggested, localFilter]);

  // keep the cursor valid when the list changes
  useEffect(() => {
    setSelected((prev) => new Set([...prev].filter((id) => lines.some((l) => l.id === id))));
    setCursor((c) => Math.min(c, Math.max(0, visible.length - 1)));
  }, [lines, visible.length]);

  // keyboard: j/k or arrows move, space toggles select, m = match top suggestion,
  // c = categorize, t = transfer, x = exclude, u = undo, esc closes the panel
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /input|textarea|select/i.test(target.tagName)) return;
      if (traceLine) return;
      if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => Math.min(visible.length - 1, c + 1)); }
      else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => Math.max(0, c - 1)); }
      else if (e.key === ' ') {
        e.preventDefault();
        const l = visible[cursor]; if (!l) return;
        setSelected((prev) => { const n = new Set(prev); n.has(l.id) ? n.delete(l.id) : n.add(l.id); return n; });
      } else if (e.key === 'Escape') { setActive(null); setSelected(new Set()); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, cursor, traceLine]);

  const toggle = (id: string) => setSelected((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const selectedLines = visible.filter((l) => selected.has(l.id));
  const netShown = visible.reduce((s, l) => s + (l.direction === 'INFLOW' ? 1 : -1) * Number(l.amount), 0);

  const bn = (id: string) => `${id}`;

  const acceptSuggestion = async (line: BarLine, s: BarSuggestion) => {
    const fd = new FormData();
    fd.append('feedLineId', line.id);
    if (s.action === 'MATCH_BANK_TX') { fd.append('bankTransactionId', s.targetId); await run(line.id, matchFeedLineAction, fd); return; }
    if (s.action === 'MATCH_VENDOR_BILL') { fd.append('entityType', 'VENDOR_BILL'); fd.append('entityId', s.targetId); await run(line.id, matchSubLedgerAction, fd); return; }
    if (s.action === 'MATCH_CORPORATE_PAYABLE') { fd.append('entityType', 'CORPORATE_PAYABLE'); fd.append('entityId', s.targetId); await run(line.id, matchSubLedgerAction, fd); return; }
    if (s.action === 'MATCH_INVOICE') { fd.append('entityType', 'ACCOUNTING_INVOICE'); fd.append('entityId', s.targetId); await run(line.id, matchSubLedgerAction, fd); return; }
    if (s.action === 'PAIR_TRANSFER') {
      fd.append('transferKind', 'INTERBANK'); fd.append('pairedFeedLineId', s.targetId);
      await run(line.id, recordStatementTransferAction, fd); return;
    }
    // Tier 4 rule: fill the triage panel with the rule's proposed account
    setActive(line.id);
  };

  const bulkAccept = async () => {
    setBulkBusy(true);
    for (const l of selectedLines) {
      const top = l.suggestions[0];
      if (top && top.confidencePct >= 80 && top.action !== 'APPLY_RULE') await acceptSuggestion(l, top);
    }
    setBulkBusy(false);
    setSelected(new Set());
  };
  const bulkExclude = async () => {
    setBulkBusy(true);
    for (const l of selectedLines) {
      const fd = new FormData();
      fd.append('feedLineId', l.id);
      fd.append('reason', 'Bulk-excluded from the statement workbench');
      await run(l.id, excludeFeedLineAction, fd);
    }
    setBulkBusy(false);
    setSelected(new Set());
  };

  /** Accept the automation's proposed account for ONE line. */
  const acceptSmartCat = async (line: BarLine, cat: BarSmartCat) => {
    const fd = new FormData();
    fd.append('feedLineId', line.id);
    fd.append('accountId', cat.accountId);
    if (cat.taxCodeId) fd.append('taxCodeId', cat.taxCodeId);
    await run(line.id, categoriseSmartAction, fd);
  };

  /** Bulk: let the automation code every selected line that clears the bar. */
  const bulkAutoCategorise = async () => {
    setBulkBusy(true);
    const fd = new FormData();
    for (const l of selectedLines) fd.append('feedLineIds', l.id);
    fd.append('minConfidencePct', '85');
    const res = await run('bulk-auto', categoriseSmartAction, fd);
    setBulkBusy(false);
    setSelected(new Set());
    if (res.ok) router.push(`/accounting/bank-feeds?status=CATEGORIZED${accountFilter ? `&account=${accountFilter}` : ''}`);
  };

  /** Bulk: force ONE account onto every selected line. */
  const bulkCategoriseTo = async () => {
    if (!bulkAccountId) { setMessage({ kind: 'error', text: 'Pick the GL account to code the selected lines to.' }); return; }
    setBulkBusy(true);
    const fd = new FormData();
    for (const l of selectedLines) fd.append('feedLineIds', l.id);
    fd.append('accountId', bulkAccountId);
    const res = await run('bulk-post', categoriseSmartAction, fd);
    setBulkBusy(false);
    setSelected(new Set());
    if (res.ok) router.push(`/accounting/bank-feeds?status=CATEGORIZED${accountFilter ? `&account=${accountFilter}` : ''}`);
  };

  const autoCount = selectedLines.filter((l) => l.smartCat && l.smartCat.confidencePct >= 85).length;
  const allVisibleSelected = visible.length > 0 && visible.every((l) => selected.has(l.id));

  return (
    <section className="overflow-hidden rounded-xl border border-cfo-line bg-white">
      {/* ---- tabs + filter bar ---- */}
      <header className="border-b border-cfo-line px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <nav className="flex flex-wrap gap-1.5" aria-label="Statement line states">
            {TABS.map((t) => {
              const isActive = tab === t.key;
              return (
                <Link
                  key={t.key}
                  href={`/accounting/bank-feeds?status=${t.key}${accountFilter ? `&account=${accountFilter}` : ''}`}
                  aria-current={isActive ? 'page' : undefined}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-semibold transition-colors ${
                    isActive ? 'border-cfo-green bg-cfo-green-soft text-cfo-green' : 'border-cfo-line bg-white text-cfo-muted hover:text-cfo-ink'
                  }`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${t.accent}`} aria-hidden />
                  {t.label}
                  <span className="font-mono text-[10px] tabular-nums opacity-75">{tally[t.key]}</span>
                </Link>
              );
            })}
          </nav>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={localFilter}
              onChange={(e) => setLocalFilter(e.target.value)}
              placeholder="Filter by narration, reference or trace…"
              className="h-8 w-[230px] rounded-lg border border-cfo-line bg-white px-2.5 text-[12px] text-cfo-ink placeholder:text-cfo-muted/60 focus:border-cfo-green focus:outline-none focus:ring-2 focus:ring-cfo-green/15"
              aria-label="Filter statement lines"
            />
            <button
              type="button"
              onClick={() => setOnlyBreaks((v) => !v)}
              aria-pressed={onlyBreaks}
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors ${onlyBreaks ? 'border-cfo-orange bg-cfo-orange-soft text-cfo-orange' : 'border-cfo-line bg-white text-cfo-muted hover:text-cfo-ink'}`}
            >
              <BsDashCircle size={12} aria-hidden /> Balance breaks
            </button>
            <button
              type="button"
              onClick={() => setOnlySuggested((v) => !v)}
              aria-pressed={onlySuggested}
              className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors ${onlySuggested ? 'border-cfo-green bg-cfo-green-soft text-cfo-green' : 'border-cfo-line bg-white text-cfo-muted hover:text-cfo-ink'}`}
            >
              <BsCheck2Circle size={12} aria-hidden /> With a suggestion
            </button>
          </div>
        </div>

        {message && (
          <div role="status" className={`mt-2 flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-[11.5px] font-semibold ${message.kind === 'ok' ? 'bg-cfo-green-soft text-cfo-green' : 'bg-cfo-red-soft text-cfo-red'}`}>
            <span className="inline-flex items-center gap-1.5">{message.kind === 'ok' ? <BsCheck2Circle size={13} aria-hidden /> : <BsXCircle size={13} aria-hidden />} {message.text}</span>
            <button type="button" onClick={() => setMessage(null)} className="text-[10.5px] font-bold uppercase tracking-[0.08em] opacity-70 hover:opacity-100">dismiss</button>
          </div>
        )}
      </header>

      {/* ---- bulk bar ---- */}
      {selected.size > 0 && (
        <div className="space-y-2 border-b border-cfo-line bg-cfo-surface-2 px-4 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11.5px] font-semibold text-cfo-ink">
              {selected.size} line{selected.size === 1 ? '' : 's'} selected
              <span className="ml-1 font-normal text-cfo-muted">
                · debit {fmt(selectedLines.reduce((s, l) => s + Number(l.debitAmount), 0).toFixed(2))}
                {' '}· credit {fmt(selectedLines.reduce((s, l) => s + Number(l.creditAmount), 0).toFixed(2))}
              </span>
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void bulkAutoCategorise()}
                disabled={bulkBusy || autoCount === 0}
                title={autoCount === 0 ? 'None of the selected lines has a confident automation proposal — pick an account instead.' : 'Code every selected line the automation is ≥85% sure about'}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-cfo-green px-3 text-[11.5px] font-bold text-white disabled:opacity-50"
              >
                <BsCheck2Circle size={12} aria-hidden /> Auto-categorise{autoCount > 0 ? ` (${autoCount})` : ''}
              </button>
              <button type="button" onClick={() => void bulkAccept()} disabled={bulkBusy} className="inline-flex h-8 items-center gap-1 rounded-lg border border-cfo-line bg-white px-3 text-[11.5px] font-semibold text-cfo-ink hover:border-cfo-green hover:text-cfo-green disabled:opacity-50">
                <BsCheck2Circle size={12} aria-hidden /> Accept top match (≥80%)
              </button>
              <button type="button" onClick={() => void bulkExclude()} disabled={bulkBusy} className="inline-flex h-8 items-center gap-1 rounded-lg border border-cfo-line bg-white px-3 text-[11.5px] font-semibold text-cfo-muted hover:text-cfo-ink disabled:opacity-50">
                <BsXCircle size={12} aria-hidden /> Exclude selected
              </button>
              <button type="button" onClick={() => setSelected(new Set())} className="inline-flex h-8 items-center rounded-lg px-2 text-[11.5px] font-semibold text-cfo-muted hover:text-cfo-ink">Clear</button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-cfo-line bg-white px-2.5 py-1.5">
            <span className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-cfo-muted">Or code them all to</span>
            <select
              aria-label="Bulk GL account"
              value={bulkAccountId}
              onChange={(e) => setBulkAccountId(e.target.value)}
              className="h-8 min-w-[260px] flex-1 rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink"
            >
              <option value="">— choose a GL account —</option>
              {accounts.filter((a) => !a.isControlAccount).map((a) => (
                <option key={a.id} value={a.id}>{a.accountCode} · {a.name}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void bulkCategoriseTo()}
              disabled={bulkBusy || !bulkAccountId}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#111C09] px-3 text-[11.5px] font-bold text-white disabled:opacity-50"
            >
              Post {selected.size} journal{selected.size === 1 ? '' : 's'}
            </button>
            {bulkBusy && <span className="text-[11px] font-semibold text-cfo-muted">Posting each line under its own lock…</span>}
          </div>
        </div>
      )}

      {/* ---- the table ---- */}
      <div className="overflow-x-auto print:overflow-visible">
        <table className="w-full">
          <thead>
            <tr className="border-b border-cfo-line bg-cfo-surface-2">
              <th className="w-8 px-2 py-2">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={() => setSelected(allVisibleSelected ? new Set() : new Set(visible.map((l) => l.id)))}
                  aria-label="Select every visible statement line"
                  title="Select every visible line"
                  className="h-3.5 w-3.5 accent-[#0C8838]"
                />
              </th>
              {['Trace', 'Date', 'Statement line', 'Debit', 'Credit', 'Balance · Δ', 'Status', 'Resolve'].map((h) => (
                <th key={h} className={`px-3 py-2 text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted ${h === 'Debit' || h === 'Credit' || h === 'Balance · Δ' ? 'text-right' : 'text-left'}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-cfo-line/70">
            {visible.map((line, i) => {
              const isSel = selected.has(line.id);
              const isCursor = i === cursor;
              const hasBreak = line.balanceCheckDelta !== '0.00';
              const topSuggestion = line.suggestions[0];
              return (
                <tr
                  key={line.id}
                  ref={(el) => { if (el) rowRefs.current.set(line.id, el); else rowRefs.current.delete(line.id); }}
                  id={`line-${line.id}`}
                  className={`align-top transition-colors ${active === line.id ? 'bg-cfo-green-soft/50' : ''} ${isSel ? 'bg-cfo-green-soft/30' : ''} ${isCursor ? 'ring-1 ring-inset ring-cfo-green/30' : ''} hover:bg-cfo-surface-2/60`}
                >
                  <td className="px-2 py-2.5 align-middle">
                    <input
                      type="checkbox"
                      checked={isSel}
                      onChange={() => toggle(line.id)}
                      aria-label={`Select statement line ${line.traceCode ?? line.description}`}
                      className="h-3.5 w-3.5 accent-[#0C8838]"
                    />
                  </td>
                  <td className="px-3 py-2.5 align-middle">
                    <button
                      type="button"
                      onClick={() => setTraceLine(line)}
                      className="inline-flex items-center gap-1 rounded-md bg-cfo-surface-2 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cfo-ink hover:bg-cfo-green-soft hover:text-cfo-green"
                      title={`Trace ${line.traceCode ?? 'untraced'} back to the ledger`}
                    >
                      {line.traceCode ?? '—'}
                    </button>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 align-middle font-mono text-[11px] tabular-nums text-cfo-muted">{line.txDate}</td>
                  <td className="max-w-[300px] px-3 py-2.5 align-middle">
                    <p className="line-clamp-2 text-[12px] leading-snug text-cfo-ink" title={line.description}>{line.description}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-cfo-muted">
                      <span className="font-mono">{line.reference ?? '—'}</span>
                      <span className="opacity-60">·</span>
                      <span className="truncate">{line.bankName} {line.bankAccountNumber}</span>
                      {/* lineage chips: what this line is linked to */}
                      {line.journalRef && <span className="inline-flex items-center rounded-full bg-cfo-navy-soft px-1.5 py-0.5 font-mono text-[9px] font-semibold text-cfo-navy">{line.journalRef}</span>}
                      {line.matchedTxRef && <span className="inline-flex items-center rounded-full bg-cfo-green-soft px-1.5 py-0.5 font-mono text-[9px] font-semibold text-cfo-green">{line.matchedTxRef}</span>}
                      {line.allocations.length > 0 && (
                        <span className="inline-flex items-center rounded-full bg-cfo-surface-2 px-1.5 py-0.5 text-[9px] font-semibold text-cfo-muted">
                          {line.allocations.length === 1
                            ? `${line.allocations[0]!.accountCode} ${line.allocations[0]!.accountName}`
                            : `${line.allocations.length} legs`}
                        </span>
                      )}
                      {line.appliedRuleName && <span className="inline-flex items-center rounded-full bg-cfo-surface-2 px-1.5 py-0.5 text-[9px] font-semibold text-cfo-muted">rule: {line.appliedRuleName}</span>}
                    </p>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right align-middle">
                    {line.debitAmount !== '0.00' ? (
                      <span className="inline-flex flex-col items-end gap-0.5">
                        <span className="font-mono text-[12.5px] font-bold tabular-nums text-cfo-red">− {fmt(line.debitAmount)}</span>
                        <span className="rounded-sm bg-cfo-red-soft px-1 text-[8.5px] font-bold uppercase tracking-[0.08em] text-cfo-red">dr · out</span>
                      </span>
                    ) : <span className="font-mono text-[12px] text-cfo-muted/35">—</span>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right align-middle">
                    {line.creditAmount !== '0.00' ? (
                      <span className="inline-flex flex-col items-end gap-0.5">
                        <span className="font-mono text-[12.5px] font-bold tabular-nums text-cfo-green">+ {fmt(line.creditAmount)}</span>
                        <span className="rounded-sm bg-cfo-green-soft px-1 text-[8.5px] font-bold uppercase tracking-[0.08em] text-cfo-green">cr · in</span>
                      </span>
                    ) : <span className="font-mono text-[12px] text-cfo-muted/35">—</span>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right align-middle">
                    <p className="font-mono text-[11px] tabular-nums text-cfo-muted">{line.runningBalance ? fmt(line.runningBalance) : '—'}</p>
                    {hasBreak ? (
                      <p className="font-mono text-[10px] font-bold tabular-nums text-cfo-orange" title="Running balance does not follow from the previous line">Δ {line.balanceCheckDelta}</p>
                    ) : (
                      <p className="font-mono text-[10px] tabular-nums text-cfo-muted/70">✓</p>
                    )}
                  </td>
                  <td className="px-3 py-2.5 align-middle">
                    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wide ${
                      line.status === 'FOR_REVIEW' ? 'bg-cfo-orange-soft text-cfo-orange'
                        : line.status === 'CATEGORIZED' ? 'bg-cfo-navy-soft text-cfo-navy'
                        : line.status === 'MATCHED' ? 'bg-cfo-green-soft text-cfo-green'
                        : 'bg-cfo-surface-2 text-cfo-muted'
                    }`}>{line.status.replaceAll('_', ' ')}</span>
                  </td>
                  <td className="min-w-[220px] px-3 py-2.5 align-middle">
                    {line.status === 'FOR_REVIEW' ? (
                      <div className="space-y-1.5">
                        {/* automated coding: narration → proposed GL account, one click to post */}
                        {line.smartCat && line.smartCat.confidencePct >= 70 ? (
                          <button
                            type="button"
                            onClick={() => void acceptSmartCat(line, line.smartCat!)}
                            disabled={pending === line.id}
                            title={`${line.smartCat.reason} · ${line.smartCat.confidencePct}% confident${line.smartCat.ruleName ? ` · rule: ${line.smartCat.ruleName}` : ''}`}
                            className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-cfo-green/35 bg-cfo-green-soft px-2.5 py-1 text-[11px] font-bold text-cfo-green hover:border-cfo-green disabled:opacity-50"
                          >
                            <BsLightningChargeFill size={11} aria-hidden />
                            <span className="truncate">Auto-code · {line.smartCat.glCode} {line.smartCat.accountName}</span>
                            <span className="shrink-0 rounded-full bg-white px-1.5 font-mono text-[9px] text-cfo-green">{line.smartCat.confidencePct}%</span>
                          </button>
                        ) : null}
                        {/* suggestion row: the top suggestion gets a one-click accept */}
                        {topSuggestion ? (
                          <button
                            type="button"
                            onClick={() => void acceptSuggestion(line, topSuggestion)}
                            disabled={pending === line.id}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-cfo-green px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-50"
                            title={`${topSuggestion.reason} — tier ${topSuggestion.tier}`}
                          >
                            <BsCheck2Circle size={12} aria-hidden /> Accept · {topSuggestion.label}
                            <span className="rounded-full bg-white/20 px-1.5 py-0 font-mono text-[9.5px]">{topSuggestion.confidencePct}%</span>
                          </button>
                        ) : (
                          <p className="text-[10.5px] text-cfo-muted/80">
                            {line.allocations.length === 0 && line.suggestions.length === 0
                              ? 'No match yet — categorise, transfer or exclude'
                              : ''}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setActive(active === line.id ? null : line.id)}
                            aria-expanded={active === line.id}
                            className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[11px] font-bold transition-colors ${active === line.id ? 'bg-cfo-green text-white' : 'bg-[#111C09] text-white hover:bg-[#1E3110]'}`}
                          >
                            {active === line.id ? 'Close triage' : 'Triage'}
                            <BsChevronRight size={10} aria-hidden className={active === line.id ? 'rotate-90' : ''} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setTraceLine(line)}
                            className="inline-flex h-7 items-center rounded-md border border-cfo-line bg-white px-2 text-[11px] font-semibold text-cfo-muted hover:text-cfo-ink"
                          >
                            Trace
                          </button>
                        </div>
                      </div>
                    ) : (
                      <LineResolvedCell line={line} run={run} pending={pending} />
                    )}
                  </td>
                </tr>
              );
            })}
            {/* inline triage row (only when a line is active) */}
            {visible.map((line) => active === line.id && line.status === 'FOR_REVIEW' ? (
              <tr key={`triage-${line.id}`} className="bg-cfo-surface-2/70">
                <td colSpan={9} className="px-4 py-4">
                  <TriagePanel
                    line={line}
                    accounts={accounts}
                    taxCodes={taxCodes}
                    banks={banks}
                    suppliers={suppliers}
                    customers={customers}
                    farmSites={farmSites}
                    run={run}
                    pending={pending}
                    onDone={() => setActive(null)}
                  />
                </td>
              </tr>
            ) : null)}
            {visible.length === 0 && (
              <tr>
                <td colSpan={9} className="px-4 py-12 text-center">
                  <p className="text-[13px] font-semibold text-cfo-ink">
                    {localFilter || query ? 'No statement lines match that filter.' : tab === 'FOR_REVIEW' ? 'No lines waiting for review.' : `No ${tab.replaceAll('_', ' ').toLowerCase()} lines yet.`}
                  </p>
                  <p className="mt-1 text-[12px] text-cfo-muted">
                    {tab === 'FOR_REVIEW' ? 'Use “Import statement” above to upload an Excel or CSV bank statement.' : 'Switch to another tab to see its lines.'}
                  </p>
                </td>
              </tr>
            )}
          </tbody>
          {visible.length > 0 && (
            <tfoot>
              <tr className="border-t border-cfo-line bg-cfo-surface-2/70">
                <td colSpan={3} className="px-3 py-2 text-[11px] font-semibold text-cfo-muted">
                  {visible.length} of {lines.length} line{lines.length === 1 ? '' : 's'} shown
                </td>
                <td className="px-3 py-2 text-[11px] text-cfo-muted" />
                <td colSpan={2} className="px-3 py-2 text-right text-[11px] text-cfo-muted">net shown</td>
                <td className="px-3 py-2 text-right font-mono text-[12px] font-bold tabular-nums text-cfo-ink">{fmt(netShown.toFixed(2))}</td>
                <td colSpan={2} className="px-3 py-2 text-[10.5px] text-cfo-muted">j/k move · space select · Esc clear</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {traceLine && (
        <StatementTraceDrawer line={traceLine} onClose={() => setTraceLine(null)} prefill={prefillByAccount[traceLine.bankAccountId]} />
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
//  RESOLVED cell — what happened to the line, with a one-click undo
// ---------------------------------------------------------------------------

function LineResolvedCell({ line, run, pending }: {
  line: BarLine;
  run: (key: string, action: (prev: AccountingActionState, fd: FormData) => Promise<AccountingActionState>, fd: FormData) => Promise<AccountingActionState>;
  pending: string | null;
}) {
  const [confirmUndo, setConfirmUndo] = useState(false);
  const undo = async () => {
    const fd = new FormData();
    fd.append('feedLineId', line.id);
    await run(line.id, undoStatementResolutionAction, fd); // action name is imported at module level below
  };
  return (
    <div className="space-y-1.5 text-[11px] text-cfo-muted">
      {line.matchedTxRef && (
        <p><span className="font-mono font-semibold text-cfo-ink">{line.matchedTxRef}</span>{line.matchedTxDescription ? <span className="block max-w-[240px] truncate" title={line.matchedTxDescription}>{line.matchedTxDescription}</span> : null}</p>
      )}
      {line.journalRef && <p className="font-mono text-cfo-ink">{line.journalRef}</p>}
      {line.allocations.length > 0 && (
        <ul className="space-y-0.5">
          {line.allocations.map((a) => (
            <li key={a.lineNo} className="flex items-center gap-1">
              <span className="font-mono text-[10px] text-cfo-muted">{a.accountCode}</span>
              <span className="max-w-[150px] truncate text-[10.5px] text-cfo-ink" title={a.accountName}>{a.accountName}</span>
              <span className="font-mono text-[10px] tabular-nums text-cfo-muted">{fmt(a.amountNgn)}</span>
              {a.partyName && <span className="max-w-[90px] truncate text-[10px] text-cfo-muted" title={a.partyName}>· {a.partyName}</span>}
            </li>
          ))}
        </ul>
      )}
      {line.resolutionMode && <p className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-cfo-muted/80">{line.resolutionMode.replaceAll('_', ' ')}</p>}
      {line.excludedReason && <p className="max-w-[230px] truncate text-[10.5px] italic" title={line.excludedReason}>{line.excludedReason}</p>}
      {(line.status === 'CATEGORIZED' || line.status === 'MATCHED') && (
        <button
          type="button"
          onClick={() => { setConfirmUndo(true); }}
          disabled={pending === line.id}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-cfo-line bg-white px-2 text-[11px] font-semibold text-cfo-muted hover:text-cfo-ink disabled:opacity-50"
        >
          <BsArrowCounterclockwise size={11} aria-hidden /> Undo
        </button>
      )}
      {confirmUndo && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/30" role="dialog" aria-modal="true" onClick={() => setConfirmUndo(false)}>
          <div className="w-[360px] rounded-xl border border-cfo-line bg-white p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <p className="text-[13px] font-bold text-cfo-ink">Undo the resolution for {line.traceCode ?? 'this line'}?</p>
            <p className="mt-1 text-[11.5px] text-cfo-muted">
              The journal booked for this statement line will be reversed (a posted reversal, not a deletion) and the line returns to review with its allocations cleared. The audit trail keeps both entries.
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmUndo(false)} className="inline-flex h-8 items-center rounded-lg border border-cfo-line bg-white px-3 text-[11.5px] font-semibold text-cfo-muted hover:text-cfo-ink">Cancel</button>
              <button type="button" disabled={pending === line.id} onClick={() => void undo()} className="inline-flex h-8 items-center rounded-lg bg-[#111C09] px-3 text-[11.5px] font-bold text-white disabled:opacity-50">Undo and reopen</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
//  TRIAGE PANEL — 4 modes, inline, no drawer
//    1. Categorise  (single account, or split across legs; optional bank fee)
//    2. Match       (settle a vendor bill / payable / invoice / PO / imprest)
//    3. Transfer    (inter-bank / FX / imprest funding)
//    4. Exclude     (with a reason)
// ---------------------------------------------------------------------------

type TriageMode = 'CATEGORIZE' | 'MATCH' | 'TRANSFER' | 'EXCLUDE';

interface LegDraft { accountId: string; amount: string; division: string; memo: string; taxCodeId: string; taxAmount: string; supplierId: string; customerId: string; farmSiteId: string }

function emptyLeg(amount: string, description: string): LegDraft {
  return { accountId: '', amount, division: 'CORPORATE_HQ', memo: description.slice(0, 60), taxCodeId: '', taxAmount: '', supplierId: '', customerId: '', farmSiteId: '' };
}

function TriagePanel({
  line, accounts, taxCodes, banks, suppliers, customers, farmSites, run, pending, onDone,
}: {
  line: BarLine;
  accounts: GlAccountOption[];
  taxCodes: TaxCodeOption[];
  banks: Array<{ id: string; label: string }>;
  suppliers: Array<{ id: string; label: string }>;
  customers: Array<{ id: string; label: string }>;
  farmSites: Array<{ id: string; label: string }>;
  run: (key: string, action: (prev: AccountingActionState, fd: FormData) => Promise<AccountingActionState>, fd: FormData) => Promise<AccountingActionState>;
  pending: string | null;
  onDone: () => void;
}) {
  const isInflow = line.direction === 'INFLOW';
  const amount = Number(line.amount);
  const [mode, setMode] = useState<TriageMode>(topMode(line));
  const [legs, setLegs] = useState<LegDraft[]>([emptyLeg(line.amount, line.description)]);
  const [bankFee, setBankFee] = useState('');
  const [bankFeeTax, setBankFeeTax] = useState('');
  const [bankFeeTaxCodeId, setBankFeeTaxCodeId] = useState('');
  const [entityType, setEntityType] = useState(isInflow ? 'ACCOUNTING_INVOICE' : 'VENDOR_BILL');
  const [vouchers, setVouchers] = useState<Array<{ id: string; label: string; detail: string; outstanding: string }>>([]);
  const [entityId, setEntityId] = useState('');
  const [transferKind, setTransferKind] = useState<'INTERBANK' | 'FX' | 'IMPREST'>('INTERBANK');
  const [toBankAccountId, setToBankAccountId] = useState('');
  const [imprestAccountId, setImprestAccountId] = useState('');
  const [imprests, setImprests] = useState<Array<{ id: string; label: string }>>([]);
  const [fxRate, setFxRate] = useState('');
  const [toAmountNative, setToAmountNative] = useState('');
  const [pairedFeedLineId, setPairedFeedLineId] = useState('');
  const [transferMemo, setTransferMemo] = useState('');
  const [excludeReason, setExcludeReason] = useState('');
  const [loadingVouchers, setLoadingVouchers] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Load the open vouchers for the chosen entity type as soon as the mode is MATCH.
  useEffect(() => {
    if (mode !== 'MATCH') return;
    let cancelled = false;
    setLoadingVouchers(true);
    void (async () => {
      try {
        const res = await fetch(`/api/accounting/bank-feeds/vouchers?type=${entityType}${isInflow ? '' : ''}&amount=${line.amount}`);
        const json = await res.json() as { ok: boolean; vouchers?: Array<{ id: string; label: string; detail: string; outstanding: string }>; imprests?: Array<{ id: string; label: string }> };
        if (cancelled) return;
        setVouchers(json.vouchers ?? []);
        if (json.imprests) setImprests(json.imprests);
      } catch {
        if (!cancelled) setVouchers([]);
      } finally {
        if (!cancelled) setLoadingVouchers(false);
      }
    })();
    return () => { cancelled = true; };
  }, [mode, entityType, line.amount, isInflow]);

  const legTotal = legs.reduce((s, l) => s + Number(l.amount || 0), 0);
  const feeN = Number(bankFee || 0);
  const diff = amount - legTotal - feeN;
  const exact = Math.abs(diff) < 0.005;

  const updateLeg = (i: number, patch: Partial<LegDraft>) => setLegs((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  const submitCategorize = async () => {
    setLocalError(null);
    if (!exact) { setLocalError(`The legs total ${fmt(legTotal.toFixed(2))}${feeN > 0 ? ` plus the bank fee ${fmt(feeN.toFixed(2))}` : ''}, which is out by ${fmt(Math.abs(diff).toFixed(2))} against the statement line of ${fmt(line.amount)}.`); return; }
    if (legs.some((l) => !l.accountId)) { setLocalError('Pick a GL account for every leg.'); return; }
    const fd = new FormData();
    fd.append('feedLineId', line.id);
    fd.append('allocationsJson', JSON.stringify(legs.map((l, i) => ({
      accountId: l.accountId, lineNo: i + 1, division: l.division, amountNgn: l.amount,
      taxCodeId: l.taxCodeId || null, taxAmountNgn: l.taxAmount || undefined,
      supplierId: l.supplierId || null, customerId: l.customerId || null, farmSiteId: l.farmSiteId || null,
      memo: l.memo || null,
    }))));
    if (bankFee) fd.append('bankFeeNgn', bankFee);
    if (bankFeeTax) fd.append('bankFeeTaxNgn', bankFeeTax);
    if (bankFeeTaxCodeId) fd.append('bankFeeTaxCodeId', bankFeeTaxCodeId);
    const res = await run(line.id, categorizeFeedLineAction, fd);
    if (res.ok) onDone();
  };

  const submitMatch = async () => {
    setLocalError(null);
    if (!entityId) { setLocalError('Choose the voucher this line settles.'); return; }
    const fd = new FormData();
    fd.append('feedLineId', line.id);
    fd.append('entityType', entityType);
    fd.append('entityId', entityId);
    if (bankFee) fd.append('bankFeeNgn', bankFee);
    if (bankFeeTax) fd.append('bankFeeTaxNgn', bankFeeTax);
    if (bankFeeTaxCodeId) fd.append('bankFeeTaxCodeId', bankFeeTaxCodeId);
    const res = await run(line.id, matchSubLedgerAction, fd);
    if (res.ok) onDone();
  };

  const submitTransfer = async () => {
    setLocalError(null);
    const fd = new FormData();
    fd.append('feedLineId', line.id);
    fd.append('transferKind', transferKind);
    if (transferKind === 'IMPREST') {
      if (!imprestAccountId) { setLocalError('Choose the imprest account being funded.'); return; }
      fd.append('imprestAccountId', imprestAccountId);
    } else {
      if (!toBankAccountId) { setLocalError('Choose the destination bank account.'); return; }
      fd.append('toBankAccountId', toBankAccountId);
      if (transferKind === 'FX') {
        if (!fxRate || !toAmountNative) { setLocalError('An FX transfer needs both the rate used and the destination amount.'); return; }
        fd.append('fxRate', fxRate);
        fd.append('toAmountNative', toAmountNative);
      }
    }
    if (pairedFeedLineId) fd.append('pairedFeedLineId', pairedFeedLineId);
    if (transferMemo) fd.append('memo', transferMemo);
    const res = await run(line.id, recordStatementTransferAction, fd);
    if (res.ok) onDone();
  };

  const submitExclude = async () => {
    setLocalError(null);
    if (excludeReason.trim().length < 3) { setLocalError('Give a short reason so the audit trail explains why the line was excluded.'); return; }
    const fd = new FormData();
    fd.append('feedLineId', line.id);
    fd.append('reason', excludeReason.trim());
    const res = await run(line.id, excludeFeedLineAction, fd);
    if (res.ok) onDone();
  };

  const payableAccounts = accounts.filter((a) => !a.isControlAccount);

  return (
    <div className="space-y-3">
      {/* header strip: the line under triage, in full */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[12px] font-bold text-cfo-ink">
            <span className="rounded-md bg-white px-1.5 py-0.5 font-mono text-[10px] text-cfo-green ring-1 ring-cfo-line">{line.traceCode ?? 'untraced'}</span>
            {line.description}
          </p>
          <p className="mt-0.5 text-[11px] text-cfo-muted">
            {line.txDate} · {line.bankName} {line.bankAccountNumber} · {line.direction === 'INFLOW' ? 'credit' : 'debit'}{' '}
            <span className="font-mono text-[11.5px] font-bold tabular-nums text-cfo-ink">{fmt(line.amount)}</span>
            {line.runningBalance && <> · balance <span className="font-mono tabular-nums">{fmt(line.runningBalance)}</span></>}
            {' '}· Excel row {line.excelRowNumber}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {(['CATEGORIZE', 'MATCH', 'TRANSFER', 'EXCLUDE'] as TriageMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => { setMode(m); setLocalError(null); }}
              className={`inline-flex h-8 items-center rounded-lg px-3 text-[11.5px] font-bold transition-colors ${mode === m ? 'bg-cfo-green text-white' : 'border border-cfo-line bg-white text-cfo-muted hover:text-cfo-ink'}`}
            >
              {m === 'CATEGORIZE' ? 'Categorise' : m === 'MATCH' ? 'Match to voucher' : m === 'TRANSFER' ? 'Transfer' : 'Exclude'}
            </button>
          ))}
          <button type="button" onClick={onDone} className="inline-flex h-8 items-center rounded-lg px-2 text-[11.5px] font-semibold text-cfo-muted hover:text-cfo-ink">Close</button>
        </div>
      </div>

      {/* ---- CATEGORIZE ---- */}
      {mode === 'CATEGORIZE' && (
        <div className="space-y-2.5">
          {legs.map((l, i) => (
            <div key={i} className="rounded-lg border border-cfo-line bg-white p-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label={`GL account for leg ${i + 1}`}
                  value={l.accountId}
                  onChange={(e) => updateLeg(i, { accountId: e.target.value })}
                  className="h-8 min-w-[220px] flex-1 rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink"
                >
                  <option value="">— GL account —</option>
                  {payableAccounts.map((a) => <option key={a.id} value={a.id}>{a.accountCode} · {a.name}</option>)}
                </select>
                <input
                  aria-label={`Amount for leg ${i + 1}`}
                  type="number" step="0.01" min="0"
                  value={l.amount}
                  onChange={(e) => updateLeg(i, { amount: e.target.value })}
                  className="h-8 w-[120px] rounded-lg border border-cfo-line bg-white px-2 text-right font-mono text-[11.5px] tabular-nums text-cfo-ink"
                />
                <select
                  aria-label={`Division for leg ${i + 1}`}
                  value={l.division}
                  onChange={(e) => updateLeg(i, { division: e.target.value })}
                  className="h-8 rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink"
                >
                  <option value="CORPORATE_HQ">Corp HQ</option><option value="AGRO_EXPORT">Agro Export</option><option value="POULTRY_FARM">Poultry Farm</option>
                </select>
                {legs.length > 1 && (
                  <button type="button" onClick={() => setLegs((p) => p.filter((_, idx) => idx !== i))} className="text-[11px] font-bold text-cfo-red hover:underline">remove</button>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  aria-label={`Memo for leg ${i + 1}`}
                  value={l.memo}
                  onChange={(e) => updateLeg(i, { memo: e.target.value })}
                  placeholder="Line memo (shown on the journal)"
                  className="h-8 min-w-[200px] flex-1 rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink"
                />
                <select
                  aria-label={`Tax code for leg ${i + 1}`}
                  value={l.taxCodeId}
                  onChange={(e) => updateLeg(i, { taxCodeId: e.target.value })}
                  className="h-8 rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink"
                >
                  <option value="">No tax</option>
                  {taxCodes.map((t) => <option key={t.id} value={t.id}>{t.code} — {t.name} ({t.ratePct}%)</option>)}
                </select>
                <input
                  aria-label={`Tax amount for leg ${i + 1}`}
                  type="number" step="0.01" min="0"
                  value={l.taxAmount}
                  onChange={(e) => updateLeg(i, { taxAmount: e.target.value })}
                  placeholder="tax ₦"
                  className="h-8 w-[110px] rounded-lg border border-cfo-line bg-white px-2 text-right font-mono text-[11.5px] tabular-nums text-cfo-ink"
                />
                <select
                  aria-label={`Party for leg ${i + 1}`}
                  value={isInflow ? l.customerId : l.supplierId}
                  onChange={(e) => updateLeg(i, isInflow ? { customerId: e.target.value } : { supplierId: e.target.value })}
                  className="h-8 max-w-[190px] rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink"
                >
                  <option value="">{isInflow ? 'No customer' : 'No supplier'}</option>
                  {(isInflow ? customers : suppliers).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
                <select
                  aria-label={`Farm site for leg ${i + 1}`}
                  value={l.farmSiteId}
                  onChange={(e) => updateLeg(i, { farmSiteId: e.target.value })}
                  className="h-8 max-w-[170px] rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink"
                >
                  <option value="">No farm site</option>
                  {farmSites.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                </select>
              </div>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setLegs((p) => [...p, emptyLeg('', line.description)])}
            className="text-[11.5px] font-bold text-cfo-green hover:underline"
          >
            + Split into another leg
          </button>

          {!isInflow && (
            <div className="flex flex-wrap items-end gap-2 rounded-lg border border-cfo-line bg-white p-2.5">
              <label className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-cfo-muted">
                Bank fee carved out (₦)
                <input type="number" step="0.01" min="0" value={bankFee} onChange={(e) => setBankFee(e.target.value)} className="ml-2 h-8 w-[110px] rounded-lg border border-cfo-line px-2 text-right font-mono text-[11.5px] tabular-nums text-cfo-ink" />
              </label>
              <label className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-cfo-muted">
                Tax on fee
                <input type="number" step="0.01" min="0" value={bankFeeTax} onChange={(e) => setBankFeeTax(e.target.value)} className="ml-2 h-8 w-[100px] rounded-lg border border-cfo-line px-2 text-right font-mono text-[11.5px] tabular-nums text-cfo-ink" />
              </label>
              <select aria-label="Tax code on the bank fee" value={bankFeeTaxCodeId} onChange={(e) => setBankFeeTaxCodeId(e.target.value)} className="h-8 rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink">
                <option value="">Fee tax code…</option>
                {taxCodes.map((t) => <option key={t.id} value={t.id}>{t.code} — {t.name}</option>)}
              </select>
            </div>
          )}

          <div className={`rounded-lg px-3 py-2 text-[11.5px] font-semibold ${exact ? 'bg-cfo-green-soft text-cfo-green' : 'bg-cfo-red-soft text-cfo-red'}`}>
            {exact
              ? `Legs${feeN > 0 ? ' + bank fee' : ''} total exactly ${fmt(line.amount)} ✓`
              : `Legs total ${fmt(legTotal.toFixed(2))}${feeN > 0 ? ` + fee ${fmt(feeN.toFixed(2))}` : ''} — out by ${fmt(Math.abs(diff).toFixed(2))} against the statement line of ${fmt(line.amount)}`}
          </div>
          {localError && <p className="rounded-lg bg-cfo-red-soft px-3 py-2 text-[11.5px] font-semibold text-cfo-red">{localError}</p>}
          <button
            type="button"
            disabled={!exact || pending === line.id}
            onClick={() => void submitCategorize()}
            className="inline-flex h-9 items-center justify-center rounded-lg bg-[#111C09] px-4 text-[12px] font-bold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending === line.id ? 'Posting…' : `Post journal${legs.length > 1 ? ` · ${legs.length} legs` : ''}`}
          </button>
        </div>
      )}

      {/* ---- MATCH ---- */}
      {mode === 'MATCH' && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-cfo-muted">
              Settles
              <select aria-label="Voucher type" value={entityType} onChange={(e) => { setEntityType(e.target.value); setEntityId(''); }} className="ml-2 h-8 rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink">
                {isInflow ? (
                  <>
                    <option value="ACCOUNTING_INVOICE">Customer invoice</option>
                    <option value="PURCHASE_ORDER">Purchase order</option>
                  </>
                ) : (
                  <>
                    <option value="VENDOR_BILL">Vendor bill</option>
                    <option value="CORPORATE_PAYABLE">Corporate payable</option>
                    <option value="IMPREST_ACCOUNT">Imprest account</option>
                  </>
                )}
              </select>
            </label>
            {!isInflow && (
              <>
                <label className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-cfo-muted">
                  Bank fee (₦)
                  <input type="number" step="0.01" min="0" value={bankFee} onChange={(e) => setBankFee(e.target.value)} className="ml-2 h-8 w-[110px] rounded-lg border border-cfo-line px-2 text-right font-mono text-[11.5px] tabular-nums text-cfo-ink" />
                </label>
                <label className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-cfo-muted">
                  Tax on fee
                  <input type="number" step="0.01" min="0" value={bankFeeTax} onChange={(e) => setBankFeeTax(e.target.value)} className="ml-2 h-8 w-[100px] rounded-lg border border-cfo-line px-2 text-right font-mono text-[11.5px] tabular-nums text-cfo-ink" />
                </label>
                <select aria-label="Tax code on the bank fee" value={bankFeeTaxCodeId} onChange={(e) => setBankFeeTaxCodeId(e.target.value)} className="h-8 rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink">
                  <option value="">Fee tax code…</option>
                  {taxCodes.map((t) => <option key={t.id} value={t.id}>{t.code} — {t.name}</option>)}
                </select>
              </>
            )}
          </div>

          {loadingVouchers ? (
            <p className="text-[11.5px] text-cfo-muted">Loading open vouchers…</p>
          ) : entityType === 'IMPREST_ACCOUNT' ? (
            <select aria-label="Imprest account" value={imprestAccountId} onChange={(e) => { setImprestAccountId(e.target.value); setEntityId(e.target.value); }} className="h-8 w-full max-w-[420px] rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink">
              <option value="">— imprest account —</option>
              {imprests.map((im) => <option key={im.id} value={im.id}>{im.label}</option>)}
            </select>
          ) : vouchers.length === 0 ? (
            <p className="rounded-lg border border-cfo-line bg-white px-3 py-2 text-[11.5px] text-cfo-muted">
              No open {entityType.replaceAll('_', ' ').toLowerCase()} with an outstanding balance of {fmt(line.amount)}{!isInflow && feeN > 0 ? ` less the fee (${fmt((amount - feeN).toFixed(2))})` : ''}. If the amount differs (part-payment, WHT, short-pay), categorise the line directly instead.
            </p>
          ) : (
            <div className="space-y-1.5">
              {vouchers.map((v) => (
                <label key={v.id} className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-[11.5px] ${entityId === v.id ? 'border-cfo-green bg-cfo-green-soft/50' : 'border-cfo-line bg-white hover:border-cfo-line-2'}`}>
                  <input type="radio" name={`voucher-${line.id}`} checked={entityId === v.id} onChange={() => setEntityId(v.id)} className="mt-0.5 h-3.5 w-3.5 accent-[#0C8838]" />
                  <span className="flex-1">
                    <span className="block font-semibold text-cfo-ink">{v.label}</span>
                    <span className="block text-[10.5px] text-cfo-muted">{v.detail}</span>
                  </span>
                  <span className="font-mono text-[11.5px] font-semibold tabular-nums text-cfo-ink">{fmt(v.outstanding)}</span>
                </label>
              ))}
            </div>
          )}

          {localError && <p className="rounded-lg bg-cfo-red-soft px-3 py-2 text-[11.5px] font-semibold text-cfo-red">{localError}</p>}
          <button
            type="button"
            disabled={!entityId || pending === line.id}
            onClick={() => void submitMatch()}
            className="inline-flex h-9 items-center justify-center rounded-lg bg-[#111C09] px-4 text-[12px] font-bold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending === line.id ? 'Settling…' : 'Settle the voucher & post the journal'}
          </button>
        </div>
      )}

      {/* ---- TRANSFER ---- */}
      {mode === 'TRANSFER' && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['INTERBANK', 'FX', 'IMPREST'] as const).map((k) => (
              <button key={k} type="button" onClick={() => setTransferKind(k)} className={`inline-flex h-8 items-center rounded-lg px-3 text-[11.5px] font-bold ${transferKind === k ? 'bg-cfo-green text-white' : 'border border-cfo-line bg-white text-cfo-muted hover:text-cfo-ink'}`}>
                {k === 'INTERBANK' ? 'Inter-bank' : k === 'FX' ? 'FX transfer' : 'Imprest funding'}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {transferKind === 'IMPREST' ? (
              <label className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-cfo-muted">
                Imprest account being funded
                <select aria-label="Imprest account" value={imprestAccountId} onChange={(e) => setImprestAccountId(e.target.value)} className="mt-1 h-8 w-full rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink">
                  <option value="">— imprest account —</option>
                  {imprests.map((im) => <option key={im.id} value={im.id}>{im.label}</option>)}
                </select>
              </label>
            ) : (
              <label className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-cfo-muted">
                Destination bank account
                <select aria-label="Destination bank account" value={toBankAccountId} onChange={(e) => setToBankAccountId(e.target.value)} className="mt-1 h-8 w-full rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink">
                  <option value="">— destination bank —</option>
                  {banks.filter((b) => !b.id || b.id !== line.bankAccountId).map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                </select>
              </label>
            )}
            <label className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-cfo-muted">
              Mirror statement line (optional — pairs the sister line)
              <input aria-label="Paired statement line" value={pairedFeedLineId} onChange={(e) => setPairedFeedLineId(e.target.value)} placeholder="auto-paired if left blank" className="mt-1 h-8 w-full rounded-lg border border-cfo-line bg-white px-2 font-mono text-[11px] text-cfo-ink" />
            </label>
          </div>
          {transferKind === 'FX' && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <label className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-cfo-muted">
                FX rate used (₦ per unit)
                <input aria-label="FX rate" type="number" step="0.0001" min="0" value={fxRate} onChange={(e) => setFxRate(e.target.value)} placeholder="e.g. 1387.0000" className="mt-1 h-8 w-full rounded-lg border border-cfo-line px-2 text-right font-mono text-[11.5px] tabular-nums text-cfo-ink" />
              </label>
              <label className="text-[10.5px] font-bold uppercase tracking-[0.06em] text-cfo-muted">
                Destination amount (in its own currency)
                <input aria-label="Destination amount" type="number" step="0.01" min="0" value={toAmountNative} onChange={(e) => setToAmountNative(e.target.value)} placeholder="e.g. 213365.00" className="mt-1 h-8 w-full rounded-lg border border-cfo-line px-2 text-right font-mono text-[11.5px] tabular-nums text-cfo-ink" />
              </label>
              <div className="rounded-lg border border-cfo-line bg-white px-3 py-2 text-[11px] text-cfo-muted">
                <p className="font-bold uppercase tracking-[0.06em]">FX result</p>
                {fxRate && toAmountNative ? (
                  <p className="mt-0.5 font-mono text-[12px] font-bold tabular-nums text-cfo-ink">
                    ₦{(Number(fxRate) * Number(toAmountNative)).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    <span className="ml-1 text-[10px] font-normal text-cfo-muted">vs statement {fmt(line.amount)}</span>
                  </p>
                ) : (
                  <p className="mt-0.5 text-[10.5px]">Enter the rate and destination amount to see the NGN value and the FX gain/loss booked to 7110.</p>
                )}
              </div>
            </div>
          )}
          <input aria-label="Transfer memo" value={transferMemo} onChange={(e) => setTransferMemo(e.target.value)} placeholder="Memo (shown on the journal)" className="h-8 w-full max-w-[420px] rounded-lg border border-cfo-line bg-white px-2 text-[11.5px] text-cfo-ink" />

          {localError && <p className="rounded-lg bg-cfo-red-soft px-3 py-2 text-[11.5px] font-semibold text-cfo-red">{localError}</p>}
          <button
            type="button"
            disabled={pending === line.id}
            onClick={() => void submitTransfer()}
            className="inline-flex h-9 items-center justify-center rounded-lg bg-[#111C09] px-4 text-[12px] font-bold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending === line.id ? 'Recording…' : `Record ${transferKind === 'IMPREST' ? 'imprest funding' : transferKind === 'FX' ? 'FX transfer' : 'inter-bank transfer'}`}
          </button>
        </div>
      )}

      {/* ---- EXCLUDE ---- */}
      {mode === 'EXCLUDE' && (
        <div className="space-y-2.5">
          <label className="block text-[10.5px] font-bold uppercase tracking-[0.06em] text-cfo-muted">
            Why is this line being excluded?
            <textarea
              aria-label="Exclusion reason"
              value={excludeReason}
              onChange={(e) => setExcludeReason(e.target.value)}
              rows={2}
              placeholder="e.g. Duplicate of a line already categorised under a different reference"
              className="mt-1 w-full rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11.5px] text-cfo-ink"
            />
          </label>
          {localError && <p className="rounded-lg bg-cfo-red-soft px-3 py-2 text-[11.5px] font-semibold text-cfo-red">{localError}</p>}
          <button
            type="button"
            disabled={pending === line.id}
            onClick={() => void submitExclude()}
            className="inline-flex h-9 items-center justify-center rounded-lg bg-[#111C09] px-4 text-[12px] font-bold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending === line.id ? 'Excluding…' : 'Exclude this line'}
          </button>
        </div>
      )}
    </div>
  );
}

/** Default mode for the panel: match when a tier-1/2 suggestion exists, else categorise. */
function topMode(line: BarLine): TriageMode {
  const top = line.suggestions[0];
  if (top && (top.action === 'MATCH_BANK_TX' || top.action === 'MATCH_VENDOR_BILL' || top.action === 'MATCH_CORPORATE_PAYABLE' || top.action === 'MATCH_INVOICE')) return 'MATCH';
  if (top && top.action === 'PAIR_TRANSFER') return 'TRANSFER';
  return 'CATEGORIZE';
}
