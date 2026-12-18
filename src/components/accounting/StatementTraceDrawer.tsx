'use client';

import Link from 'next/link';
import { useState } from 'react';
import { BsBoxArrowUpRight, BsCheckCircleFill, BsClockHistory, BsExclamationTriangleFill } from 'react-icons/bs';

import SlideOverDrawer from '@/components/ui/SlideOverDrawer';
import type { BarLine, Prefill } from '@/components/accounting/BankFeedWorkbench';

const fmt = (v: string): string =>
  `₦${Number(v).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * StatementTraceDrawer — the audit-tracing panel.
 *
 * Opens from any trace code (`STM-…`) badge on the workbench or from a ledger
 * journal. It answers, in one place:
 *
 *   WHERE did this ledger entry come from?  ← the statement line, its trace
 *   code, the import batch, the exact Excel sheet and row.
 *   WHAT is it?                              ← the raw narration and the raw
 *   date text as they appeared in the spreadsheet, the debit/credit split and
 *   the running-balance delta.
 *   WHERE did it go?                         ← every allocation (GL account,
 *   division, party, tax), the journal entry it posted, the sub-ledger
 *   voucher it settled, the ERP bank transaction it matched or the sister
 *   statement line it paired with.
 *
 * "Prefill reconciliation" carries the statement's closing balance and its
 * period into `/accounting/reconciliation` via query params so the accountant
 * does not retype numbers the statement already proved.
 */
export default function StatementTraceDrawer({
  line, onClose, prefill,
}: {
  line: BarLine;
  onClose: () => void;
  prefill?: Prefill;
}) {
  const [copied, setCopied] = useState(false);

  const copyTrace = async () => {
    if (!line.traceCode) return;
    try { await navigator.clipboard.writeText(line.traceCode); setCopied(true); setTimeout(() => setCopied(false), 1400); } catch { /* clipboard blocked */ }
  };

  const reconHref = (() => {
    const p = new URLSearchParams();
    p.set('bankAccountId', line.bankAccountId);
    p.set('from', 'statement');
    if (prefill) {
      p.set('statementEndingBalance', prefill.statementEndingBalance);
      p.set('statementStartDate', prefill.statementStartDate);
      p.set('statementEndDate', prefill.statementEndDate);
    }
    return `/accounting/reconciliation?${p.toString()}`;
  })();

  return (
    <SlideOverDrawer
      open
      onClose={onClose}
      title={line.traceCode ? `Statement trace · ${line.traceCode}` : 'Statement trace'}
      subtitle="Where this money came from, what it is, and where it went — read from the ledger at the moment you opened it."
      width="2xl"
    >
      <div className="space-y-4">
        {/* ---- the statement line itself ---- */}
        <section className="rounded-xl border border-cfo-line bg-cfo-surface-2/60 p-3.5">
          <div className="flex items-start justify-between gap-2">
            <p className="text-[13px] font-bold leading-snug text-cfo-ink">{line.description}</p>
            <button
              type="button"
              onClick={() => void copyTrace()}
              title="Copy the trace code"
              className="shrink-0 rounded-md bg-white px-2 py-1 font-mono text-[10px] font-semibold text-cfo-green ring-1 ring-cfo-line hover:bg-cfo-green-soft"
            >
              {copied ? 'copied ✓' : `${line.traceCode ?? 'no trace'} ⧉`}
            </button>
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[11px] sm:grid-cols-4">
            <div>
              <dt className="font-bold uppercase tracking-[0.08em] text-cfo-muted">Date</dt>
              <dd className="mt-0.5 font-mono tabular-nums text-cfo-ink">{line.txDate}</dd>
            </div>
            <div>
              <dt className="font-bold uppercase tracking-[0.08em] text-cfo-muted">Debit</dt>
              <dd className={`mt-0.5 font-mono tabular-nums ${line.debitAmount !== '0.00' ? 'font-bold text-cfo-red' : 'text-cfo-muted/50'}`}>{line.debitAmount !== '0.00' ? `− ${fmt(line.debitAmount)}` : '—'}</dd>
            </div>
            <div>
              <dt className="font-bold uppercase tracking-[0.08em] text-cfo-muted">Credit</dt>
              <dd className={`mt-0.5 font-mono tabular-nums ${line.creditAmount !== '0.00' ? 'font-bold text-cfo-green' : 'text-cfo-muted/50'}`}>{line.creditAmount !== '0.00' ? `+ ${fmt(line.creditAmount)}` : '—'}</dd>
            </div>
            <div>
              <dt className="font-bold uppercase tracking-[0.08em] text-cfo-muted">Running balance</dt>
              <dd className="mt-0.5 font-mono tabular-nums text-cfo-ink">{line.runningBalance ? fmt(line.runningBalance) : '—'}</dd>
            </div>
          </dl>
          {line.balanceCheckDelta !== '0.00' && (
            <p className="mt-3 flex items-start gap-1.5 rounded-lg bg-cfo-orange-soft px-2.5 py-1.5 text-[11px] text-cfo-orange">
              <BsExclamationTriangleFill size={12} className="mt-0.5 shrink-0" aria-hidden />
              <span>Running-balance break of <span className="font-mono font-bold tabular-nums">{fmt(line.balanceCheckDelta)}</span> — this line did not follow from the previous balance. Check the source spreadsheet around row {line.excelRowNumber}.</span>
            </p>
          )}
        </section>

        {/* ---- provenance: the file itself ---- */}
        <section>
          <h3 className="mb-1.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-cfo-muted">Provenance — the file</h3>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl border border-cfo-line bg-white p-3.5 text-[11.5px] sm:grid-cols-3">
            <div>
              <dt className="text-[10px] font-bold uppercase tracking-[0.08em] text-cfo-muted">Import batch</dt>
              <dd className="mt-0.5 font-mono font-semibold text-cfo-ink">{line.importRef}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-[10px] font-bold uppercase tracking-[0.08em] text-cfo-muted">File</dt>
              <dd className="mt-0.5 truncate font-mono text-cfo-ink" title={line.importFile}>{line.importFile}</dd>
            </div>
            <div>
              <dt className="text-[10px] font-bold uppercase tracking-[0.08em] text-cfo-muted">Excel row</dt>
              <dd className="mt-0.5 font-mono text-cfo-ink">{line.excelRowNumber}</dd>
            </div>
            <div>
              <dt className="text-[10px] font-bold uppercase tracking-[0.08em] text-cfo-muted">Date as written</dt>
              <dd className="mt-0.5 font-mono text-cfo-ink">{line.rawDateText ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-[10px] font-bold uppercase tracking-[0.08em] text-cfo-muted">Bank account</dt>
              <dd className="mt-0.5 text-cfo-ink">{line.bankName} <span className="font-mono text-cfo-muted">{line.bankAccountNumber}</span></dd>
            </div>
            <div className="col-span-2 sm:col-span-3">
              <dt className="text-[10px] font-bold uppercase tracking-[0.08em] text-cfo-muted">Raw narration (verbatim from the spreadsheet)</dt>
              <dd className="mt-0.5 whitespace-pre-wrap break-words font-mono text-[10.5px] leading-relaxed text-cfo-ink">{line.rawNarration || line.description}</dd>
            </div>
            {line.reference && (
              <div className="col-span-2 sm:col-span-3">
                <dt className="text-[10px] font-bold uppercase tracking-[0.08em] text-cfo-muted">Reference</dt>
                <dd className="mt-0.5 font-mono text-cfo-ink">{line.reference}</dd>
              </div>
            )}
          </dl>
        </section>

        {/* ---- where the line went ---- */}
        <section>
          <h3 className="mb-1.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-cfo-muted">Lineage — where the money went</h3>
          {line.status === 'FOR_REVIEW' && line.allocations.length === 0 ? (
            <p className="rounded-xl border border-dashed border-cfo-line bg-white px-3.5 py-3 text-[11.5px] text-cfo-muted">
              This line has not been resolved yet — it is still waiting for review. Close this panel and open its <strong className="text-cfo-ink">Triage</strong> row to categorise, match, transfer or exclude it.
            </p>
          ) : (
            <div className="space-y-2">
              {line.allocations.length > 0 && (
                <div className="overflow-hidden rounded-xl border border-cfo-line bg-white">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-cfo-line bg-cfo-surface-2">
                        {['#', 'GL account', 'Division', 'Amount', 'Tax', 'Party / entity', 'Memo'].map((h) => (
                          <th key={h} className={`px-2.5 py-1.5 text-[9.5px] font-bold uppercase tracking-[0.1em] text-cfo-muted ${h === 'Amount' || h === 'Tax' ? 'text-right' : 'text-left'}`}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-cfo-line/60">
                      {line.allocations.map((a) => (
                        <tr key={a.lineNo}>
                          <td className="px-2.5 py-1.5 font-mono text-[10.5px] tabular-nums text-cfo-muted">{a.lineNo}</td>
                          <td className="px-2.5 py-1.5">
                            <p className="font-mono text-[10.5px] text-cfo-muted">{a.accountCode}</p>
                            <p className="text-[11px] text-cfo-ink">{a.accountName}</p>
                          </td>
                          <td className="px-2.5 py-1.5 text-[10.5px] text-cfo-muted">{a.division.replaceAll('_', ' ')}</td>
                          <td className="px-2.5 py-1.5 text-right font-mono text-[11px] font-semibold tabular-nums text-cfo-ink">{fmt(a.amountNgn)}</td>
                          <td className="px-2.5 py-1.5 text-right font-mono text-[10.5px] tabular-nums text-cfo-muted">{a.taxAmountNgn !== '0.00' ? fmt(a.taxAmountNgn) : '—'}</td>
                          <td className="px-2.5 py-1.5 text-[10.5px] text-cfo-ink">
                            {a.partyName ?? (a.linkedEntityType ? a.linkedEntityType.replaceAll('_', ' ').toLowerCase() : '—')}
                          </td>
                          <td className="max-w-[140px] truncate px-2.5 py-1.5 text-[10.5px] text-cfo-muted" title={a.memo ?? undefined}>{a.memo ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* links out to the ledger */}
              <div className="flex flex-wrap gap-2">
                {line.journalRef && (
                  <Link
                    href={`/accounting/journals?q=${encodeURIComponent(line.journalRef)}`}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-cfo-line bg-white px-3 text-[11.5px] font-semibold text-cfo-ink hover:border-cfo-green hover:text-cfo-green"
                  >
                    Journal {line.journalRef} <BsBoxArrowUpRight size={11} aria-hidden />
                  </Link>
                )}
                {line.matchedTxRef && (
                  <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-cfo-line bg-white px-3 text-[11.5px] font-semibold text-cfo-ink">
                    Matched <span className="font-mono">{line.matchedTxRef}</span>
                  </span>
                )}
                {line.resolutionMode && (
                  <span className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-cfo-surface-2 px-3 text-[10.5px] font-bold uppercase tracking-[0.08em] text-cfo-muted">
                    {line.resolutionMode.replaceAll('_', ' ')}
                  </span>
                )}
              </div>
            </div>
          )}
        </section>

        {/* ---- reconciliation prefill ---- */}
        <section className="rounded-xl border border-cfo-line bg-white p-3.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-1.5 text-[11.5px] font-bold text-cfo-ink">
                <BsClockHistory size={13} aria-hidden /> Reconciliation prefill
              </h3>
              <p className="mt-0.5 text-[11px] leading-relaxed text-cfo-muted">
                Carries this account&apos;s statement anchor into the reconciliation drawer, so the ending balance and period appear already proven by the statement instead of being retyped.
              </p>
            </div>
          </div>
          {prefill ? (
            <dl className="mt-2 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
              <div>
                <dt className="font-bold uppercase tracking-[0.08em] text-cfo-muted">Start</dt>
                <dd className="mt-0.5 font-mono tabular-nums text-cfo-ink">{prefill.statementStartDate}</dd>
              </div>
              <div>
                <dt className="font-bold uppercase tracking-[0.08em] text-cfo-muted">End</dt>
                <dd className="mt-0.5 font-mono tabular-nums text-cfo-ink">{prefill.statementEndDate}</dd>
              </div>
              <div>
                <dt className="font-bold uppercase tracking-[0.08em] text-cfo-muted">Ending balance</dt>
                <dd className="mt-0.5 font-mono font-bold tabular-nums text-cfo-ink">{prefill.statementEndingBalance ? fmt(prefill.statementEndingBalance) : '—'}</dd>
              </div>
              <div>
                <dt className="font-bold uppercase tracking-[0.08em] text-cfo-muted">From</dt>
                <dd className="mt-0.5 font-mono text-cfo-ink">{prefill.importRef}</dd>
              </div>
            </dl>
          ) : (
            <p className="mt-2 text-[11px] text-cfo-muted">No statement anchor is recorded for this account yet — import a statement that carries a running balance.</p>
          )}
          <Link
            href={reconHref}
            className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-lg bg-cfo-navy px-3.5 text-[12px] font-bold text-white hover:bg-cfo-navy-2"
          >
            Open reconciliation prefilled <BsBoxArrowUpRight size={12} aria-hidden />
          </Link>
        </section>

        {line.status === 'CATEGORIZED' && line.journalRef && (
          <p className="flex items-center gap-1.5 rounded-lg bg-cfo-green-soft px-3 py-2 text-[11px] font-semibold text-cfo-green">
            <BsCheckCircleFill size={12} aria-hidden /> Resolved and posted — this statement line, its allocations and journal {line.journalRef} are linked in both directions.
          </p>
        )}
      </div>
    </SlideOverDrawer>
  );
}
