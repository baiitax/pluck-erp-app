'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BsArrowRepeat,
  BsCheckCircleFill,
  BsCloudArrowUp,
  BsExclamationTriangleFill,
  BsFileEarmarkSpreadsheet,
  BsFileEarmarkText,
  BsInfoCircle,
  BsLightningChargeFill,
  BsXCircleFill,
} from 'react-icons/bs';

import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextInput } from '@/components/forms/FormField';
import SlideOverDrawer from '@/components/ui/SlideOverDrawer';
import { importBankStatementAction } from '@/actions/accounting';

export interface BankOption { id: string; label: string }

interface ParsedColumn { index: number; header: string; samples: string[] }
interface PreviewRow {
  excelRowNumber: number;
  txDate: string;
  valueDate: string | null;
  rawDateText: string;
  description: string;
  reference: string | null;
  direction: 'INFLOW' | 'OUTFLOW';
  debitAmount: string;
  creditAmount: string;
  amount: string;
  runningBalance: string | null;
  balanceCheckDelta: string;
  intraDaySeq: number;
  localFingerprint: string;
}
interface PreviewIssue { excelRowNumber: number; kind: string; severity: string; message: string }
interface Manifest {
  checked: boolean; passed: boolean; breaks: number;
  firstBreak: { excelRowNumber: number; expected: string; actual: string; delta: string } | null;
  priorClosingBalance: string | null;
  impliedOpeningBalance: string | null;
  priorComparison: { status: string; message: string } | null;
}
interface ParsePayload {
  ok: true;
  fileName: string;
  fileSha256: string;
  kind: 'xlsx' | 'csv';
  sheets: string[];
  sheet: string;
  headerRowNumber: number;
  headerRowIndex: number;
  columns: ParsedColumn[];
  mapping: Record<string, number>;
  unmapped: string[];
  amountMode: 'DUAL' | 'SINGLE';
  dateOrderUsed: string;
  totalRows: number;
  rows: PreviewRow[];
  previewRows: PreviewRow[];
  issues: PreviewIssue[];
  totals: { inflow: string; outflow: string; net: string; openingBalance: string | null; closingBalance: string | null };
  counts: { considered: number; accepted: number; rejected: number; ignored: number; warnings: number };
  continuity: Manifest;
  considered: number;
  accepted: number;
  rejected: number;
  balanceChecked: boolean;
  dateRange: { from: string; to: string } | null;
}
interface ManualPayload {
  fileName: string; fileSha256: string; kind: 'xlsx' | 'csv';
  sheets: string[]; sheet: string; headerRowNumber: number;
  columns: ParsedColumn[]; mapping: Record<string, number>;
  amountMode: 'DUAL' | 'SINGLE';
}
interface ParseError { code: string; error: string; preview?: string[]; manual?: ManualPayload }

/**
 * Excel / CSV bank-statement import — four steps, nothing written until the
 * last one:
 *
 *   1  Source      — drop or pick the file (.xlsx / .csv). "Download template"
 *                    fetches the canonical 7-column workbook from
 *                    /api/accounting/bank-feeds/template.
 *   2  Verify      — the file's own sheet, its detected header row, its date
 *                    order and amount mode, and the **column mapping** the
 *                    engine produced, all overridable. Choosing a different
 *                    column, header row or sheet re-reads the file.
 *   3  Review      — one scorecard: rows accepted, rows rejected (with the
 *                    Excel row number and reason), non-transaction rows
 *                    skipped, the running-balance continuity proof (line by
 *                    line), and a live preview of accepted rows with their
 *                    trace, debit/credit split and balance delta.
 *   4  Commit      — choose the bank account, confirm the closing balance
 *                    anchor (prefilled from the file when it has a balance
 *                    column), then import. Every line gets a STM- trace code.
 */

const CANONICAL: Array<{ key: string; label: string; required: boolean; hint: string }> = [
  { key: 'transactionDate', label: 'Transaction date', required: true, hint: 'Date the bank posted the movement' },
  { key: 'valueDate', label: 'Value date', required: false, hint: 'Optional; defaults to the transaction date' },
  { key: 'narration', label: 'Narration', required: true, hint: 'Particulars / description' },
  { key: 'reference', label: 'Reference', required: false, hint: 'NIP session ID / cheque / SWIFT ref' },
  { key: 'debit', label: 'Debit (out)', required: false, hint: 'Money out' },
  { key: 'credit', label: 'Credit (in)', required: false, hint: 'Money in' },
  { key: 'amount', label: 'Amount (signed)', required: false, hint: 'Single signed amount — negative = out' },
  { key: 'drCrIndicator', label: 'DR / CR flag', required: false, hint: 'Separate DR/CR column when the bank uses absolute amounts' },
  { key: 'runningBalance', label: 'Running balance', required: false, hint: 'Closing balance after this line' },
];

const DATE_ORDERS: Array<{ value: string; label: string }> = [
  { value: 'AUTO', label: 'Auto-detect' },
  { value: 'DD_MM_YYYY', label: 'DD/MM/YYYY (Nigeria/UK)' },
  { value: 'YYYY_MM_DD', label: 'YYYY-MM-DD (ISO)' },
  { value: 'MM_DD_YYYY', label: 'MM/DD/YYYY (US)' },
];

const fmt = (v: string): string =>
  `₦${Number(v).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

const STEP_LABELS = ['1 · Choose file', '2 · Verify columns', '3 · Review rows', '4 · Import'] as const;

export default function BankStatementImportDrawer({ banks }: { banks: BankOption[] }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [file, setFile] = useState<File | null>(null);
  const [pasted, setPasted] = useState('');
  const [mode, setMode] = useState<'file' | 'paste'>('file');
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ParseError | null>(null);
  const [data, setData] = useState<ParsePayload | null>(null);
  const [sheet, setSheet] = useState('');
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [headerRowNumber, setHeaderRowNumber] = useState<number | undefined>(undefined);
  const [dateOrder, setDateOrder] = useState('AUTO');
  const [amountMode, setAmountMode] = useState('DUAL');
  const [strictBalance, setStrictBalance] = useState(false);
  const [bankAccountId, setBankAccountId] = useState('');
  const [fileName, setFileName] = useState('');
  const [closingBalance, setClosingBalance] = useState('');
  const [showAllIssues, setShowAllIssues] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const reset = useCallback(() => {
    setStep(1); setFile(null); setPasted(''); setData(null); setError(null); setBusy(false);
    setSheet(''); setMapping({}); setShowAllIssues(false); setDragOver(false);
    setStrictBalance(false); setHeaderRowNumber(undefined); setDateOrder('AUTO');
    setAmountMode('DUAL'); setClosingBalance(''); setFileName('');
  }, []);

  const applyPayload = useCallback((json: ParsePayload) => {
    setData(json);
    setMapping(json.mapping);
    setSheet(json.sheet);
    setFileName(json.fileName);
    setAmountMode(json.amountMode);
    setHeaderRowNumber(json.headerRowNumber);
    setClosingBalance(json.totals.closingBalance ?? '');
    setError(null);
  }, []);

  const readFile = useCallback(async (
    f: File,
    overrides: { sheetName?: string; strict?: boolean; hdr?: number; order?: string; amount?: string; map?: Record<string, number> } = {},
  ) => {
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', f);
      if (overrides.sheetName) fd.append('sheet', overrides.sheetName);
      if (overrides.strict) fd.append('strictBalance', 'true');
      if (overrides.hdr) fd.append('headerRowNumber', String(overrides.hdr));
      if (overrides.order && overrides.order !== 'AUTO') fd.append('dateOrder', overrides.order);
      if (overrides.amount) fd.append('amountMode', overrides.amount);
      if (overrides.map) fd.append('columnMap', JSON.stringify(overrides.map));
      const res = await fetch('/api/accounting/bank-feeds/parse', { method: 'POST', body: fd });
      const json = (await res.json()) as ParsePayload | (ParseError & { ok: false });
      if (!res.ok || json.ok !== true) {
        setError({ code: (json as ParseError).code ?? 'PARSE_FAILED', error: (json as ParseError).error ?? 'The file could not be read.', preview: (json as ParseError).preview, manual: (json as ParseError).manual });
        setData(null);
        if ((json as ParseError).manual) {
          setMapping((json as ParseError).manual!.mapping);
          setSheet((json as ParseError).manual!.sheet);
          setFileName((json as ParseError).manual!.fileName);
          setHeaderRowNumber((json as ParseError).manual!.headerRowNumber);
          setStep(2);
        }
        return;
      }
      applyPayload(json);
      setStep((s) => (s === 1 ? 2 : s));
    } catch {
      setError({ code: 'NETWORK', error: 'The upload did not reach the server. Check your connection and try again.' });
    } finally {
      setBusy(false);
    }
  }, [applyPayload]);

  const readPaste = useCallback(async (text: string, overrides: { order?: string; amount?: string; map?: Record<string, number> } = {}) => {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/accounting/bank-feeds/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csvText: text, fileName: 'pasted-statement.csv', ...overrides }),
      });
      const json = (await res.json()) as ParsePayload | (ParseError & { ok: false });
      if (!res.ok || json.ok !== true) {
        setError({ code: (json as ParseError).code ?? 'PARSE_FAILED', error: (json as ParseError).error ?? 'The statement could not be read.', preview: (json as ParseError).preview });
        setData(null);
        return;
      }
      applyPayload(json);
      setStep((s) => (s === 1 ? 2 : s));
    } catch {
      setError({ code: 'NETWORK', error: 'The statement did not reach the server. Try again.' });
    } finally {
      setBusy(false);
    }
  }, [applyPayload]);

  const pick = useCallback((f: File | null | undefined) => {
    if (!f) return;
    const lower = f.name.toLowerCase();
    if (lower.endsWith('.xls') && !lower.endsWith('.xlsx')) {
      setError({ code: 'LEGACY_XLS', error: 'Legacy .xls workbooks cannot be read. In Excel choose File → Save As → “Excel Workbook (.xlsx)”, then upload that file.' });
      return;
    }
    if (!/\.(xlsx|xlsm|csv|txt)$/i.test(lower)) {
      setError({ code: 'UNSUPPORTED_TYPE', error: 'That file type is not supported. Upload an .xlsx workbook or a .csv file.' });
      return;
    }
    setFile(f);
    void readFile(f);
  }, [readFile]);

  // Re-read with the chosen mapping whenever the accountant confirms one.
  const applyMapping = useCallback((next: Record<string, number>) => {
    setMapping(next);
    const hdr = headerRowNumber;
    if (file) void readFile(file, { sheetName: sheet, strict: strictBalance, hdr, order: dateOrder, amount: amountMode, map: next });
    else if (pasted.trim()) void readPaste(pasted, { order: dateOrder, amount: amountMode, map: next });
  }, [file, pasted, sheet, strictBalance, headerRowNumber, dateOrder, amountMode, readFile, readPaste]);

  // Changing the sheet, header row, date order or amount mode triggers a re-read.
  useEffect(() => {
    if (!file || !open || !data) return;
    if (sheet && sheet !== data.sheet) void readFile(file, { sheetName: sheet, strict: strictBalance, hdr: headerRowNumber, order: dateOrder, amount: amountMode, map: mapping });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet]);

  // Keep `data.amountMode` in sync with the dropdown, re-read when the accountant changes it.
  const onAmountMode = (v: string) => { setAmountMode(v as 'DUAL' | 'SINGLE'); if (file) void readFile(file, { sheetName: sheet, strict: strictBalance, hdr: headerRowNumber, order: dateOrder, amount: v, map: mapping }); };
  const onDateOrder = (v: string) => { setDateOrder(v); if (file) void readFile(file, { sheetName: sheet, strict: strictBalance, hdr: headerRowNumber, order: v, amount: amountMode, map: mapping }); };
  const onHeaderRow = (v: number) => { setHeaderRowNumber(v); if (file) void readFile(file, { sheetName: sheet, strict: strictBalance, hdr: v, order: dateOrder, amount: amountMode, map: mapping }); };

  const columns = data?.columns ?? error?.manual?.columns ?? [];
  const hasDate = mapping.transactionDate !== undefined && mapping.transactionDate >= 0;
  const hasNarration = mapping.narration !== undefined && mapping.narration >= 0;
  const hasAmount = (mapping.debit !== undefined && mapping.debit >= 0) || (mapping.credit !== undefined && mapping.credit >= 0) || (mapping.amount !== undefined && mapping.amount >= 0);
  const ready = hasDate && hasNarration && hasAmount && bankAccountId !== '' && (data?.accepted ?? 0) > 0;

  const accepted = data?.accepted ?? 0;
  const rejected = data?.rejected ?? 0;
  const warnings = data?.issues.filter((i) => i.severity === 'warning') ?? [];
  const errors = data?.issues.filter((i) => i.severity === 'error') ?? [];
  const ignored = data?.counts.ignored ?? 0;
  const continuity = data?.continuity ?? null;

  const importMeta = useMemo(() => JSON.stringify({
    fileSha256: data?.fileSha256,
    fileFormat: data?.kind === 'xlsx' ? 'XLSX' : 'CSV',
    sheetName: data?.sheet,
    detectedHeaderRow: data?.headerRowNumber,
    dateFormatUsed: data?.dateOrderUsed,
    openingBalance: data?.totals.openingBalance ?? null,
    closingBalance: closingBalance || (data?.totals.closingBalance ?? null),
    totalDebits: data?.totals.outflow,
    totalCredits: data?.totals.inflow,
    balanceContinuityPassed: data?.continuity.passed,
    continuityWarningNotes: data?.continuity.breaks ? (data.continuity.firstBreak ? `First break at row ${data.continuity.firstBreak.excelRowNumber}: expected ${data.continuity.firstBreak.expected}, found ${data.continuity.firstBreak.actual} (delta ${data.continuity.firstBreak.delta}).` : null) : null,
    columnMappingSnapshot: { mapping, amountMode, dateOrder: data?.dateOrderUsed, headerRow: data?.headerRowNumber, sheet: data?.sheet },
  }), [data, closingBalance, mapping, amountMode]);

  const downloadTemplate = () => {
    const a = document.createElement('a');
    a.href = '/api/accounting/bank-feeds/template';
    a.download = 'Pluck-Agro-Bank-Statement-Template.xlsx';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <>
      <button
        type="button"
        onClick={() => { reset(); setOpen(true); }}
        className="group inline-flex h-9 items-center gap-1.5 rounded-lg bg-cfo-navy px-3.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-cfo-navy-2"
      >
        <BsCloudArrowUp size={14} aria-hidden />
        Import statement
      </button>

      <SlideOverDrawer
        open={open}
        onClose={() => { setOpen(false); reset(); }}
        title="Import a bank statement"
        subtitle="Four steps: choose the file, confirm how its columns were read, review every row, then commit it to the ledger with a trace code on each line."
        width="2xl"
      >
        {/* ---- step rail ---- */}
        <div className="mb-4 flex items-center gap-1 text-[10px]" aria-label="Import steps">
          {STEP_LABELS.map((label, i) => {
            const n = (i + 1) as 1 | 2 | 3 | 4;
            const active = step === n;
            const done = step > n;
            return (
              <button
                key={label}
                type="button"
                disabled={n > step && !data}
                onClick={() => { if (n <= step || (data && n <= 3)) setStep(n); }}
                className={`flex-1 rounded-lg border px-2 py-1.5 text-center text-[10px] font-bold uppercase tracking-[0.08em] transition-colors ${
                  active ? 'border-cfo-green bg-cfo-green-soft text-cfo-green' : done ? 'border-cfo-line bg-white text-cfo-ink' : 'border-cfo-line bg-cfo-surface-2/60 text-cfo-muted'
                } disabled:cursor-not-allowed disabled:opacity-60`}
              >
                {done ? '✓ ' : ''}{label}
              </button>
            );
          })}
        </div>

        <div className="space-y-4">
          {/* ================================================================ */}
          {/*  STEP 1 · SOURCE                                                 */}
          {/* ================================================================ */}
          {step === 1 && (
            <>
              <div className="flex items-center justify-between gap-2">
                <div className="flex gap-2">
                  {(['file', 'paste'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => { setMode(m); setError(null); }}
                      className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12px] font-semibold transition-colors ${mode === m ? 'bg-cfo-navy text-white' : 'border border-cfo-line bg-white text-cfo-muted hover:text-cfo-ink'}`}
                    >
                      {m === 'file' ? <BsFileEarmarkSpreadsheet size={13} aria-hidden /> : <BsFileEarmarkText size={13} aria-hidden />}
                      {m === 'file' ? 'Upload file' : 'Paste CSV'}
                    </button>
                  ))}
                </div>
                <button type="button" onClick={downloadTemplate} className="inline-flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-[0.08em] text-cfo-green hover:underline">
                  <BsFileEarmarkText size={12} aria-hidden /> Download template
                </button>
              </div>

              {mode === 'file' ? (
                <div
                  onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => { e.preventDefault(); setDragOver(false); pick(e.dataTransfer.files?.[0]); }}
                  className={`relative rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
                    dragOver ? 'border-cfo-green bg-cfo-green-soft' : 'border-cfo-line bg-cfo-surface-2/60 hover:border-cfo-green/50'
                  }`}
                >
                  <input ref={inputRef} type="file" accept=".xlsx,.xlsm,.csv,.txt" className="sr-only" onChange={(e) => pick(e.target.files?.[0])} />
                  <BsCloudArrowUp size={26} className="mx-auto mb-2 text-cfo-green" aria-hidden />
                  <p className="text-[13px] font-semibold text-cfo-ink">
                    Drop the statement here, or{' '}
                    <button type="button" onClick={() => inputRef.current?.click()} className="text-cfo-green underline underline-offset-2">browse</button>
                  </p>
                  <p className="mt-1 text-[11px] text-cfo-muted">
                    .xlsx or .csv · up to 10 MB · 10,000 rows per upload · read on the server, formulas not executed
                  </p>
                  {file && (
                    <p className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-cfo-line bg-white px-2.5 py-1 font-mono text-[10.5px] text-cfo-ink">
                      <BsFileEarmarkSpreadsheet size={11} aria-hidden /> {file.name} · {bytes(file.size)}
                    </p>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  <textarea
                    value={pasted}
                    onChange={(e) => setPasted(e.target.value)}
                    rows={6}
                    placeholder={'Transaction Date,Value Date,Narration / Description,Reference / Session ID,Debit (Money Out),Credit (Money In),Running Balance\n01/04/2026,01/04/2026,NIP CHARGE,FEE-1,52.50,,7249895.00'}
                    className="w-full rounded-xl border border-cfo-line bg-white px-3 py-2 font-mono text-[11.5px] text-cfo-ink focus:border-cfo-green focus:outline-none focus:ring-4 focus:ring-cfo-green/15"
                  />
                  <button
                    type="button"
                    onClick={() => void readPaste(pasted)}
                    disabled={!pasted.trim() || busy}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-cfo-green px-3 text-[12px] font-bold text-white disabled:opacity-50"
                  >
                    <BsArrowRepeat size={12} aria-hidden /> Read pasted statement
                  </button>
                </div>
              )}

              {busy && (
                <p className="flex items-center gap-2 rounded-xl border border-cfo-line bg-white px-3 py-2.5 text-[12px] text-cfo-muted">
                  <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-cfo-line border-t-cfo-green" />
                  Reading the file, detecting the header and mapping the columns…
                </p>
              )}

              {error && (
                <div role="alert" className="rounded-xl border border-cfo-red/25 bg-cfo-red-soft px-3.5 py-3 text-[12px] text-cfo-red">
                  <p className="flex items-center gap-1.5 font-bold"><BsXCircleFill size={13} aria-hidden /> {error.code === 'NO_HEADER' ? 'Header row not found' : error.code === 'LEGACY_XLS' ? 'Legacy .xls file' : 'Could not read the file'}</p>
                  <p className="mt-1 leading-relaxed">{error.error}</p>
                  {error.preview && error.preview.length > 0 && (
                    <div className="mt-2 rounded-lg bg-white/70 p-2 font-mono text-[10.5px] text-cfo-ink/80">
                      <p className="mb-0.5 font-sans text-[10px] font-bold uppercase tracking-wide text-cfo-muted">First rows of your file</p>
                      {error.preview.map((p, i) => <p key={i} className="truncate">{p}</p>)}
                    </div>
                  )}
                  {error.manual && (
                    <button type="button" onClick={() => { setError(null); setStep(2); }} className="mt-2 inline-flex h-8 items-center rounded-lg bg-white px-3 text-[11.5px] font-bold text-cfo-red ring-1 ring-cfo-red/30 hover:bg-cfo-red-soft">
                      Map the columns by hand →
                    </button>
                  )}
                </div>
              )}

              {!busy && !error && (
                <div className="rounded-xl border border-cfo-line bg-cfo-surface-2/60 px-4 py-3 text-[11.5px] leading-relaxed text-cfo-muted">
                  <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-ink">What the importer expects</p>
                  <p>
                    A header row anywhere in the first 30 rows (bank title blocks are skipped) with the canonical 7 columns —
                    <strong className="text-cfo-ink"> Transaction Date</strong>, <strong className="text-cfo-ink">Narration</strong>,
                    {' '}<strong className="text-cfo-ink">Debit</strong> / <strong className="text-cfo-ink">Credit</strong> (or one signed
                    {' '}<strong className="text-cfo-ink">Amount</strong>), optional <strong className="text-cfo-ink">Value Date</strong>,
                    {' '}<strong className="text-cfo-ink">Reference</strong> and <strong className="text-cfo-ink">Running Balance</strong>.
                    Common bank names (Narration, Withdrawal, Deposit, Particulars, Balance) are recognised automatically.
                  </p>
                </div>
              )}
            </>
          )}

          {/* ================================================================ */}
          {/*  STEP 2 · VERIFY THE READ (columns, sheet, dates, amount mode)   */}
          {/* ================================================================ */}
          {step === 2 && (data || error?.manual) && (
            <>
              {error && (data === null) && (
                <div role="alert" className="rounded-xl border border-cfo-orange/30 bg-cfo-orange-soft px-3.5 py-2.5 text-[11.5px] text-cfo-orange">
                  <p className="font-bold">No header was recognised automatically — the first row of columns is shown below. Pick the row that carries the column names, then map them.</p>
                </div>
              )}

              {/* The file we read */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-cfo-line bg-cfo-surface-2/70 px-3 py-2 text-[11px] text-cfo-muted">
                <span className="inline-flex items-center gap-1"><BsInfoCircle size={12} aria-hidden /> Sheet <strong className="text-cfo-ink">{data?.sheet ?? sheet}</strong></span>
                {data && <span>Header on row <strong className="text-cfo-ink">{data.headerRowNumber}</strong></span>}
                {data?.sheets && data.sheets.length > 1 && (
                  <label className="inline-flex items-center gap-1.5">
                    Sheet
                    <select value={sheet} onChange={(e) => setSheet(e.target.value)} className="h-7 rounded-md border border-cfo-line bg-white px-1.5 text-[11px] text-cfo-ink">
                      {data.sheets.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </label>
                )}
                {data && <span>Dates read as <strong className="text-cfo-ink">{data.dateOrderUsed.replaceAll('_', '/').replace('/Y/Y/Y/Y', '/YYYY')}</strong></span>}
                {data && <span>Amount mode <strong className="text-cfo-ink">{data.amountMode === 'DUAL' ? 'Debit + Credit' : 'Single signed'}</strong></span>}
              </div>

              {/* Re-read controls */}
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-cfo-line bg-white p-3 sm:grid-cols-3">
                <Field label="Header row (1-based Excel row)">
                  <TextInput
                    type="number"
                    min={1}
                    value={headerRowNumber ?? ''}
                    onChange={(e) => onHeaderRow(Number(e.target.value) || 1)}
                    placeholder="detected automatically"
                  />
                </Field>
                <Field label="Date order for ambiguous dates">
                  <Select value={dateOrder} onChange={(e) => onDateOrder(e.target.value)}>
                    {DATE_ORDERS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
                  </Select>
                </Field>
                <Field label="Amount columns">
                  <Select value={amountMode} onChange={(e) => onAmountMode(e.target.value)}>
                    <option value="DUAL">Debit + Credit (two columns)</option>
                    <option value="SINGLE">Single signed Amount (or Amount + DR/CR)</option>
                  </Select>
                </Field>
              </div>

              {/* Column mapping */}
              <div className="rounded-xl border border-cfo-line bg-white">
                <div className="flex items-center justify-between border-b border-cfo-line px-3 py-2">
                  <h3 className="text-[11px] font-bold uppercase tracking-[0.1em] text-cfo-ink">Column mapping</h3>
                  <span className="text-[10.5px] text-cfo-muted">Auto-detected from the header — change any field if it guessed wrong</span>
                </div>
                <div className="grid grid-cols-1 gap-x-4 gap-y-2 p-3 sm:grid-cols-2">
                  {CANONICAL.map((f) => {
                    const idx = mapping[f.key];
                    const mappedHeader = idx !== undefined && idx >= 0 ? columns[idx]?.header : '';
                    return (
                      <label key={f.key} className="flex items-center gap-2">
                        <span className="w-[112px] shrink-0 text-[10.5px] font-bold uppercase tracking-[0.06em] text-cfo-muted" title={f.hint}>
                          {f.label}{f.required && <span className="text-cfo-red">*</span>}
                        </span>
                        <select
                          value={idx ?? -1}
                          onChange={(e) => applyMapping({ ...mapping, [f.key]: Number(e.target.value) })}
                          className={`h-8 min-w-0 flex-1 rounded-lg border px-2 text-[11.5px] text-cfo-ink ${mappedHeader ? 'border-cfo-line bg-white' : f.required ? 'border-cfo-red/40 bg-cfo-red-soft' : 'border-cfo-line bg-cfo-surface-2 text-cfo-muted'}`}
                        >
                          <option value={-1}>{f.required ? '— choose a column —' : '— not in this file —'}</option>
                          {columns.map((c) => (
                            <option key={c.index} value={c.index}>{c.header}{c.samples[0] ? ` · ${c.samples[0].slice(0, 24)}` : ''}</option>
                          ))}
                        </select>
                      </label>
                    );
                  })}
                </div>
                <p className="border-t border-cfo-line px-3 py-2 text-[10.5px] text-cfo-muted">
                  Use <strong>Debit + Credit</strong>, or a single signed <strong>Amount</strong> (negative = money out), optionally with a
                  {' '}<strong>DR/CR</strong> flag column. Changing a mapping re-reads the file immediately.
                </p>
              </div>

              <div className="flex items-center justify-between gap-2">
                <button type="button" onClick={() => setStep(1)} className="inline-flex h-9 items-center rounded-lg border border-cfo-line bg-white px-3 text-[12px] font-semibold text-cfo-ink hover:bg-cfo-surface-2">
                  ← Back to the file
                </button>
                <button
                  type="button"
                  disabled={!data || !hasDate || !hasNarration || !hasAmount}
                  onClick={() => setStep(3)}
                  className="inline-flex h-9 items-center rounded-lg bg-cfo-navy px-4 text-[12px] font-bold text-white transition-colors hover:bg-cfo-navy-2 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Review the rows →
                </button>
              </div>
              {(!hasDate || !hasNarration || !hasAmount) && (
                <p className="text-center text-[11px] font-semibold text-cfo-red">
                  Map at least the transaction date, the narration and one of Debit / Credit / Amount to continue.
                </p>
              )}
            </>
          )}

          {/* ================================================================ */}
          {/*  STEP 3 · REVIEW — scorecard, continuity, exceptions, preview    */}
          {/* ================================================================ */}
          {step === 3 && data && (
            <>
              {/* scorecard */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-xl border border-cfo-line bg-white px-3 py-2.5">
                  <p className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Rows accepted</p>
                  <p className="mt-0.5 text-[17px] font-bold tabular-nums text-cfo-ink">{accepted}</p>
                  <p className="text-[10px] text-cfo-muted">of {data.considered} data rows</p>
                </div>
                <div className={`rounded-xl border px-3 py-2.5 ${rejected > 0 ? 'border-cfo-red/30 bg-cfo-red-soft' : 'border-cfo-line bg-white'}`}>
                  <p className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Rejected</p>
                  <p className={`mt-0.5 text-[17px] font-bold tabular-nums ${rejected > 0 ? 'text-cfo-red' : 'text-cfo-ink'}`}>{rejected}</p>
                  <p className="text-[10px] text-cfo-muted">{warnings.length} warning{warnings.length === 1 ? '' : 's'}</p>
                </div>
                <div className="rounded-xl border border-cfo-line bg-white px-3 py-2.5">
                  <p className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Money in</p>
                  <p className="mt-0.5 text-[13.5px] font-bold tabular-nums text-cfo-green">{fmt(data.totals.inflow)}</p>
                  <p className="text-[10px] text-cfo-muted">credits</p>
                </div>
                <div className="rounded-xl border border-cfo-line bg-white px-3 py-2.5">
                  <p className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Money out</p>
                  <p className="mt-0.5 text-[13.5px] font-bold tabular-nums text-cfo-ink">{fmt(data.totals.outflow)}</p>
                  <p className="text-[10px] text-cfo-muted">debits</p>
                </div>
              </div>

              {/* continuity proof */}
              {continuity && (
                <div className={`rounded-xl border px-3.5 py-3 text-[11.5px] ${
                  !continuity.checked ? 'border-cfo-line bg-cfo-surface-2/60 text-cfo-muted'
                    : continuity.passed ? 'border-cfo-green/30 bg-cfo-green-soft text-cfo-green'
                    : 'border-cfo-orange/30 bg-cfo-orange-soft text-cfo-orange'
                }`}>
                  <p className="flex items-center gap-1.5 font-bold">
                    {!continuity.checked ? <BsInfoCircle size={13} aria-hidden /> : continuity.passed ? <BsCheckCircleFill size={13} aria-hidden /> : <BsExclamationTriangleFill size={13} aria-hidden />}
                    {!continuity.checked
                      ? 'No running balance in this file — continuity cannot be proved line by line'
                      : continuity.passed
                        ? 'Running balance reconciles at every line'
                        : `Running balance breaks at ${continuity.breaks} line${continuity.breaks === 1 ? '' : 's'}`}
                  </p>
                  {continuity.checked && continuity.passed && data.totals.openingBalance && (
                    <p className="mt-1 tabular-nums">
                      Opening {fmt(data.totals.openingBalance)} + net {fmt(data.totals.net)} = closing {data.totals.closingBalance ? fmt(data.totals.closingBalance) : '—'}
                    </p>
                  )}
                  {!continuity.passed && continuity.firstBreak && (
                    <p className="mt-1 tabular-nums">
                      Row {continuity.firstBreak.excelRowNumber}: expected {fmt(continuity.firstBreak.expected)}, found {fmt(continuity.firstBreak.actual)} — out by {fmt(continuity.firstBreak.delta)}.
                    </p>
                  )}
                  {continuity.priorComparison && continuity.priorComparison.status !== 'NO_PRIOR_STATEMENT' && (
                    <p className="mt-1 opacity-90">{continuity.priorComparison.message}</p>
                  )}
                </div>
              )}

              {/* exceptions */}
              {(errors.length > 0 || warnings.length > 0 || ignored > 0) && (
                <div className="rounded-xl border border-cfo-line bg-white">
                  <div className="flex items-center justify-between border-b border-cfo-line px-3 py-2">
                    <h3 className="text-[11px] font-bold uppercase tracking-[0.1em] text-cfo-ink">Rows that need attention</h3>
                    <button type="button" onClick={() => setShowAllIssues((v) => !v)} className="text-[10.5px] font-semibold text-cfo-green hover:underline">
                      {showAllIssues ? 'Show fewer' : `Show all ${data.issues.length}`}
                    </button>
                  </div>
                  <ul className="divide-y divide-cfo-line/70">
                    {(showAllIssues ? data.issues : data.issues.slice(0, 8)).map((i, n) => (
                      <li key={n} className="flex items-start gap-2 px-3 py-2 text-[11.5px]">
                        {i.severity === 'error'
                          ? <BsXCircleFill size={12} className="mt-0.5 shrink-0 text-cfo-red" aria-hidden />
                          : i.severity === 'warning'
                            ? <BsExclamationTriangleFill size={12} className="mt-0.5 shrink-0 text-cfo-orange" aria-hidden />
                            : <BsInfoCircle size={12} className="mt-0.5 shrink-0 text-cfo-muted" aria-hidden />}
                        <span className="shrink-0 font-mono text-[10.5px] text-cfo-muted">row {i.excelRowNumber}</span>
                        <span className={i.severity === 'error' ? 'text-cfo-red' : i.severity === 'warning' ? 'text-cfo-orange' : 'text-cfo-muted'}>{i.message}</span>
                      </li>
                    ))}
                  </ul>
                  {ignored > 0 && (
                    <p className="border-t border-cfo-line px-3 py-2 text-[10.5px] text-cfo-muted">
                      {ignored} non-transaction row{ignored === 1 ? '' : 's'} were skipped (opening balance, closing balance, totals, captions) — see the list above.
                    </p>
                  )}
                  {rejected > 0 && (
                    <p className="border-t border-cfo-line bg-cfo-orange-soft px-3 py-2 text-[10.5px] leading-relaxed text-cfo-orange">
                      Rows in red are left out of the import — the {accepted} clean rows still go in. Fix the spreadsheet and re-upload if you need them.
                    </p>
                  )}
                </div>
              )}

              {/* preview */}
              <div className="overflow-hidden rounded-xl border border-cfo-line bg-white">
                <div className="flex items-center justify-between border-b border-cfo-line px-3 py-2">
                  <h3 className="text-[11px] font-bold uppercase tracking-[0.1em] text-cfo-ink">Preview</h3>
                  <span className="text-[10.5px] text-cfo-muted">
                    {data.rows.length > data.previewRows.length
                      ? `first ${data.previewRows.length} of ${accepted} rows — all ${accepted} will be imported`
                      : `${accepted} rows`}
                  </span>
                </div>
                <div className="max-h-[230px] overflow-auto">
                  <table className="w-full">
                    <thead className="sticky top-0 bg-cfo-surface-2">
                      <tr className="border-b border-cfo-line">
                        {['Row', 'Date', 'Narration', 'Reference', 'Debit', 'Credit', 'Balance', 'Δ'].map((h) => (
                          <th key={h} className={`px-3 py-1.5 text-[9.5px] font-bold uppercase tracking-[0.1em] text-cfo-muted ${h === 'Debit' || h === 'Credit' || h === 'Balance' || h === 'Δ' ? 'text-right' : 'text-left'}`}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-cfo-line/60">
                      {data.previewRows.slice(0, 60).map((r) => (
                        <tr key={r.excelRowNumber} className="hover:bg-cfo-surface-2/50">
                          <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[10px] text-cfo-muted tabular-nums">{r.excelRowNumber}</td>
                          <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[10.5px] text-cfo-muted tabular-nums">{r.txDate}</td>
                          <td className="max-w-[200px] truncate px-3 py-1.5 text-[11px] text-cfo-ink" title={r.description}>{r.description}</td>
                          <td className="max-w-[90px] truncate px-3 py-1.5 font-mono text-[10.5px] text-cfo-muted">{r.reference ?? '—'}</td>
                          <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono text-[10.5px] font-bold tabular-nums text-cfo-red">{r.debitAmount !== '0.00' ? `− ${fmt(r.debitAmount)}` : '—'}</td>
                          <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono text-[10.5px] font-bold tabular-nums text-cfo-green">{r.creditAmount !== '0.00' ? `+ ${fmt(r.creditAmount)}` : '—'}</td>
                          <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono text-[10.5px] tabular-nums text-cfo-muted">{r.runningBalance ? fmt(r.runningBalance) : '—'}</td>
                          <td className={`whitespace-nowrap px-3 py-1.5 text-right font-mono text-[10.5px] tabular-nums ${r.balanceCheckDelta !== '0.00' ? 'font-bold text-cfo-orange' : 'text-cfo-muted'}`} title={r.balanceCheckDelta !== '0.00' ? `Balance break: ${r.balanceCheckDelta}` : 'Balance reconciles'}>
                            {r.balanceCheckDelta !== '0.00' ? r.balanceCheckDelta : '✓'}
                          </td>
                        </tr>
                      ))}
                      {data.previewRows.length === 0 && (
                        <tr><td colSpan={8} className="px-3 py-6 text-center text-[11.5px] text-cfo-muted">No readable rows in this file.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <button type="button" onClick={() => setStep(2)} className="inline-flex h-9 items-center rounded-lg border border-cfo-line bg-white px-3 text-[12px] font-semibold text-cfo-ink hover:bg-cfo-surface-2">
                  ← Back to the mapping
                </button>
                <button
                  type="button"
                  disabled={accepted === 0}
                  onClick={() => setStep(4)}
                  className="inline-flex h-9 items-center rounded-lg bg-cfo-navy px-4 text-[12px] font-bold text-white transition-colors hover:bg-cfo-navy-2 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Import {accepted} line{accepted === 1 ? '' : 's'} →
                </button>
              </div>
            </>
          )}

          {/* ================================================================ */}
          {/*  STEP 4 · COMMIT                                                 */}
          {/* ================================================================ */}
          {step === 4 && data && (
            <>
              <div className="rounded-xl border border-cfo-line bg-cfo-surface-2/60 px-3.5 py-3 text-[11.5px] text-cfo-muted">
                <p className="font-bold text-cfo-ink">
                  {accepted} statement line{accepted === 1 ? '' : 's'} will be imported
                  {rejected > 0 ? `, ${rejected} rejected row${rejected === 1 ? '' : 's'} left out` : ''}
                  {ignored > 0 ? `, ${ignored} non-transaction row${ignored === 1 ? '' : 's'} skipped` : ''}.
                </p>
                <p className="mt-1">
                  Every line receives an immutable trace code <span className="font-mono text-cfo-ink">STM-YYMM-••••-••••-•••••</span> tying it to
                  this file, this sheet, row {data.headerRowNumber === 1 ? '1' : data.headerRowNumber} and the exact Excel row it was read from.
                </p>
                {data.dateRange && (
                  <p className="mt-1">Statement period: <strong className="text-cfo-ink">{data.dateRange.from} → {data.dateRange.to}</strong></p>
                )}
              </div>

              <FormShell
                action={importBankStatementAction}
                onResult={(state) => {
                  if (state.ok && state.message) {
                    try { sessionStorage.setItem('bankfeed:toast', state.message); } catch { /* storage disabled */ }
                  }
                }}
                onSuccess={() => {
                  setOpen(false); reset();
                  // Reload so the workbench arrives with the new lines, the
                  // automation proposals and the import-history row.
                  window.location.assign('/accounting/bank-feeds');
                }}
                className="space-y-3"
              >
                <input type="hidden" name="rowsJson" value={JSON.stringify(data.rows)} />
                <input type="hidden" name="importMeta" value={importMeta} />

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Bank account this statement belongs to">
                    <Select name="bankAccountId" required value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)}>
                      <option value="" disabled>Select bank account…</option>
                      {banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                    </Select>
                  </Field>
                  <Field label="File name (for the audit trail)">
                    <TextInput name="fileName" value={fileName} onChange={(e) => setFileName(e.target.value)} placeholder="zenith-apr-2026.xlsx" />
                  </Field>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Closing statement balance (anchor for the next upload)">
                    <TextInput
                      name="closingBalance"
                      value={closingBalance}
                      onChange={(e) => setClosingBalance(e.target.value)}
                      placeholder="prefilled from the file"
                      inputMode="decimal"
                    />
                  </Field>
                  <div className="flex items-end">
                    <label className="flex w-full items-start gap-2 rounded-xl border border-cfo-line bg-cfo-surface-2/60 px-3 py-2 text-[11px] text-cfo-muted">
                      <input
                        type="checkbox"
                        checked={strictBalance}
                        onChange={(e) => { setStrictBalance(e.target.checked); if (file) void readFile(file, { sheetName: sheet, strict: e.target.checked, hdr: headerRowNumber, order: dateOrder, amount: amountMode, map: mapping }); }}
                        className="mt-0.5 h-3.5 w-3.5 accent-[#0C8838]"
                      />
                      <span>
                        <strong className="text-cfo-ink">Strict balance check</strong> — reject any row whose running balance does not follow from the previous line.
                        {data.balanceChecked ? ' The file carries a balance column.' : ' This file has no balance column.'}
                      </span>
                    </label>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={!ready}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-cfo-navy text-[13px] font-bold text-white transition-colors hover:bg-cfo-navy-2 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <BsLightningChargeFill size={13} aria-hidden />
                  Import {accepted} line{accepted === 1 ? '' : 's'}
                </button>
                {!ready && (
                  <p className="text-center text-[11px] font-semibold text-cfo-red">
                    {bankAccountId === '' ? 'Choose the bank account this statement belongs to.' : 'Map at least the date, narration and one amount column.'}
                  </p>
                )}
                <p className="text-center text-[10.5px] leading-relaxed text-cfo-muted">
                  Duplicate protection: each line is fingerprinted (bank · date · direction · amount · reference · intra-day sequence), so re-uploading an overlapping statement never double-counts.
                </p>
              </FormShell>

              <button type="button" onClick={() => setStep(3)} className="inline-flex h-9 items-center rounded-lg border border-cfo-line bg-white px-3 text-[12px] font-semibold text-cfo-ink hover:bg-cfo-surface-2">
                ← Back to the review
              </button>
            </>
          )}
        </div>
      </SlideOverDrawer>
    </>
  );
}
