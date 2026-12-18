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
  txDate: string; description: string; reference: string | null;
  direction: 'INFLOW' | 'OUTFLOW'; amount: string; runningBalance: string | null;
}
interface PreviewIssue { sheetRow: number; code: string; severity: string; message: string }
interface ParsePayload {
  ok: true;
  fileName: string;
  kind: 'xlsx' | 'csv';
  sheets: string[];
  sheet: string;
  headerRowIndex: number;
  columns: ParsedColumn[];
  mapping: Record<string, number>;
  unmapped: string[];
  dateRange: { from: string; to: string } | null;
  rows: PreviewRow[];
  previewRows: PreviewRow[];
  issues: PreviewIssue[];
  totals: { inflow: string; outflow: string; net: string };
  considered: number;
  accepted: number;
  rejected: number;
  balanceChecked: boolean;
  totalRows: number;
}
interface ParseError { code: string; error: string; preview?: string[] }

/** Canonical field → the header names the importer will look for. */
const CANONICAL: Array<{ key: string; label: string; required: boolean; hint: string }> = [
  { key: 'date', label: 'Date', required: true, hint: 'Transaction / value date' },
  { key: 'description', label: 'Description', required: true, hint: 'Narration or particulars' },
  { key: 'reference', label: 'Reference', required: false, hint: 'Bank ref / instrument no' },
  { key: 'debit', label: 'Debit', required: false, hint: 'Money out' },
  { key: 'credit', label: 'Credit', required: false, hint: 'Money in' },
  { key: 'amount', label: 'Amount', required: false, hint: 'Single signed amount' },
  { key: 'balance', label: 'Balance', required: false, hint: 'Running balance' },
];

const fmt = (v: string): string =>
  `₦${Number(v).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Excel / CSV bank-statement import.
 *
 *   1. Drop or pick a file (.xlsx, .xlsm, .csv) — POSTed to
 *      `/api/accounting/bank-feeds/parse`, which reads it and auto-detects the
 *      header row and column mapping.
 *   2. Review: the detected columns with sample values, the mapped canonical
 *      fields (each overridable), accepted/rejected counts and the exact rows
 *      that failed with the reason.
 *   3. Import: the reviewed rows are submitted to `importBankStatementAction`
 *      with the final column map.
 *
 * Nothing is written until step 3; re-reading the file is free.
 */
export default function BankStatementImportDrawer({ banks }: { banks: BankOption[] }) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [pasted, setPasted] = useState('');
  const [mode, setMode] = useState<'file' | 'paste'>('file');
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ParseError | null>(null);
  const [data, setData] = useState<ParsePayload | null>(null);
  const [sheet, setSheet] = useState('');
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [bankAccountId, setBankAccountId] = useState('');
  const [fileName, setFileName] = useState('');
  const [strictBalance, setStrictBalance] = useState(false);
  const [showAllIssues, setShowAllIssues] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const reset = useCallback(() => {
    setFile(null); setPasted(''); setData(null); setError(null); setBusy(false);
    setSheet(''); setMapping({}); setShowAllIssues(false); setDragOver(false);
    setStrictBalance(false);
  }, []);

  const readFile = useCallback(async (f: File, sheetName = '', strict = false) => {
    setBusy(true);
    setError(null);
    setData(null);
    try {
      const fd = new FormData();
      fd.append('file', f);
      if (sheetName) fd.append('sheet', sheetName);
      if (strict) fd.append('strictBalance', 'true');
      const res = await fetch('/api/accounting/bank-feeds/parse', { method: 'POST', body: fd });
      const json = (await res.json()) as ParsePayload | (ParseError & { ok: false });
      if (!res.ok || json.ok !== true) {
        setError({ code: (json as ParseError).code ?? 'PARSE_FAILED', error: (json as ParseError).error ?? 'The file could not be read.', preview: (json as ParseError).preview });
        return;
      }
      setData(json);
      setMapping(json.mapping);
      setSheet(json.sheet);
      setFileName(json.fileName);
    } catch {
      setError({ code: 'NETWORK', error: 'The upload did not reach the server. Check your connection and try again.' });
    } finally {
      setBusy(false);
    }
  }, []);

  const readPaste = useCallback(async (text: string) => {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    setData(null);
    try {
      const res = await fetch('/api/accounting/bank-feeds/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csvText: text, fileName: 'pasted-statement.csv' }),
      });
      const json = (await res.json()) as ParsePayload | (ParseError & { ok: false });
      if (!res.ok || json.ok !== true) {
        setError({ code: (json as ParseError).code ?? 'PARSE_FAILED', error: (json as ParseError).error ?? 'The statement could not be read.', preview: (json as ParseError).preview });
        return;
      }
      setData(json);
      setMapping(json.mapping);
      setSheet(json.sheet);
      setFileName(json.fileName);
    } catch {
      setError({ code: 'NETWORK', error: 'The statement did not reach the server. Try again.' });
    } finally {
      setBusy(false);
    }
  }, []);

  // Re-read when the user picks a different sheet or toggles strict balance.
  useEffect(() => {
    if (!file || !open || !data) return;
    if (sheet && sheet !== data.sheet) void readFile(file, sheet, strictBalance);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet]);

  const pick = useCallback((f: File | null | undefined) => {
    if (!f) return;
    const lower = f.name.toLowerCase();
    if (lower.endsWith('.xls')) {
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

  const columnMap = useMemo(() => {
    const h = (key: string): string | undefined => {
      const idx = mapping[key];
      return idx === undefined || idx < 0 ? undefined : data?.columns[idx]?.header;
    };
    return {
      date: h('date'), description: h('description'), reference: h('reference'),
      debit: h('debit'), credit: h('credit'), amount: h('amount'), balance: h('balance'),
    };
  }, [mapping, data]);

  const ready = Boolean(data && columnMap.date && columnMap.description && (columnMap.debit || columnMap.credit || columnMap.amount));
  const hasErrors = (data?.rejected ?? 0) > 0;
  const warnings = data?.issues.filter((i) => i.severity === 'warning') ?? [];
  const errors = data?.issues.filter((i) => i.severity === 'error') ?? [];

  const downloadTemplate = () => {
    const headers = ['Date', 'Description', 'Reference', 'Debit', 'Credit', 'Balance'];
    const sample = [
      ['01/11/2026', 'NIP TRANSFER FROM BAIWA GUM ARABIC LTD', 'NIP-88213', '', '2500000.00', '7250000.00'],
      ['01/11/2026', 'NIP CHARGE — TRANSFER FEE', 'FEE-00121', '52.50', '', '7249947.50'],
      ['02/11/2026', 'VAT ON BANK CHARGES', 'VAT-00982', '3.94', '', '7249943.56'],
    ];
    const csv = [headers, ...sample].map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\r\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pluck-bank-statement-template.csv';
    a.click();
    URL.revokeObjectURL(url);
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
        subtitle="Upload the Excel or CSV statement your bank sent. Pluck Agro reads the header, maps the columns, and flags every row it cannot interpret."
        width="2xl"
      >
        <div className="space-y-4">
          {/* ---- step 1 · source ---- */}
          <div className="flex items-center gap-2 text-[10.5px] font-bold uppercase tracking-[0.12em] text-cfo-muted">
            <span className="grid h-5 w-5 place-items-center rounded-full bg-cfo-navy text-white">1</span>
            Choose the statement file
            <span className="mx-1 h-px flex-1 bg-cfo-line" />
            <button type="button" onClick={downloadTemplate} className="inline-flex items-center gap-1 text-[10.5px] font-bold normal-case tracking-normal text-cfo-green hover:underline">
              <BsFileEarmarkText size={12} aria-hidden /> Download template
            </button>
          </div>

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

          {mode === 'file' ? (
            <div
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); pick(e.dataTransfer.files?.[0]); }}
              className={`relative rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
                dragOver ? 'border-cfo-green bg-cfo-green-soft' : 'border-cfo-line bg-cfo-surface-2/60 hover:border-cfo-green/50'
              }`}
            >
              <input
                ref={inputRef}
                type="file"
                accept=".xlsx,.xlsm,.csv,.txt"
                className="sr-only"
                onChange={(e) => pick(e.target.files?.[0])}
              />
              <BsCloudArrowUp size={26} className="mx-auto mb-2 text-cfo-green" aria-hidden />
              <p className="text-[13px] font-semibold text-cfo-ink">
                Drop the statement here, or{' '}
                <button type="button" onClick={() => inputRef.current?.click()} className="text-cfo-green underline underline-offset-2">
                  browse
                </button>
              </p>
              <p className="mt-1 text-[11px] text-cfo-muted">
                .xlsx, .xlsm or .csv · up to 8 MB · the file stays on your server and is read only for the preview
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
                placeholder={'Date,Description,Reference,Debit,Credit,Balance\n01/11/2026,NIP CHARGE,FEE001,52.50,,7249947.50'}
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
              <p className="flex items-center gap-1.5 font-bold"><BsXCircleFill size={13} aria-hidden /> {error.code === 'NO_HEADER' ? 'Header row not found' : 'Could not read the file'}</p>
              <p className="mt-1 leading-relaxed">{error.error}</p>
              {error.preview && error.preview.length > 0 && (
                <div className="mt-2 rounded-lg bg-white/70 p-2 font-mono text-[10.5px] text-cfo-ink/80">
                  <p className="mb-0.5 font-sans text-[10px] font-bold uppercase tracking-wide text-cfo-muted">First rows of your file</p>
                  {error.preview.map((p, i) => <p key={i} className="truncate">{p}</p>)}
                </div>
              )}
            </div>
          )}

          {/* ---- step 2 · review ---- */}
          {data && (
            <>
              <div className="flex items-center gap-2 pt-1 text-[10.5px] font-bold uppercase tracking-[0.12em] text-cfo-muted">
                <span className="grid h-5 w-5 place-items-center rounded-full bg-cfo-navy text-white">2</span>
                Review what was read
                <span className="mx-1 h-px flex-1 bg-cfo-line" />
              </div>

              {/* summary tiles */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-xl border border-cfo-line bg-white px-3 py-2.5">
                  <p className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Rows read</p>
                  <p className="mt-0.5 text-[17px] font-bold tabular-nums text-cfo-ink">{data.accepted}</p>
                  <p className="text-[10px] text-cfo-muted">of {data.considered} data rows</p>
                </div>
                <div className={`rounded-xl border px-3 py-2.5 ${data.rejected > 0 ? 'border-cfo-red/30 bg-cfo-red-soft' : 'border-cfo-line bg-white'}`}>
                  <p className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Rejected</p>
                  <p className={`mt-0.5 text-[17px] font-bold tabular-nums ${data.rejected > 0 ? 'text-cfo-red' : 'text-cfo-ink'}`}>{data.rejected}</p>
                  <p className="text-[10px] text-cfo-muted">{warnings.length} warning{warnings.length === 1 ? '' : 's'}</p>
                </div>
                <div className="rounded-xl border border-cfo-line bg-white px-3 py-2.5">
                  <p className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Money in</p>
                  <p className="mt-0.5 text-[14px] font-bold tabular-nums text-cfo-green">{fmt(data.totals.inflow)}</p>
                </div>
                <div className="rounded-xl border border-cfo-line bg-white px-3 py-2.5">
                  <p className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Money out</p>
                  <p className="mt-0.5 text-[14px] font-bold tabular-nums text-cfo-ink">{fmt(data.totals.outflow)}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-cfo-line bg-cfo-surface-2/70 px-3 py-2 text-[11px] text-cfo-muted">
                <span className="inline-flex items-center gap-1"><BsInfoCircle size={12} aria-hidden /> Sheet <strong className="text-cfo-ink">{data.sheet}</strong></span>
                <span>Header on row <strong className="text-cfo-ink">{data.headerRowIndex + 1}</strong></span>
                {data.dateRange && <span>Period <strong className="text-cfo-ink">{data.dateRange.from} → {data.dateRange.to}</strong></span>}
                {data.balanceChecked && <span className="inline-flex items-center gap-1 text-cfo-green"><BsCheckCircleFill size={11} aria-hidden /> Running balance checked</span>}
                {data.sheets.length > 1 && (
                  <label className="inline-flex items-center gap-1.5">
                    Sheet
                    <select
                      value={sheet}
                      onChange={(e) => setSheet(e.target.value)}
                      className="h-7 rounded-md border border-cfo-line bg-white px-1.5 text-[11px] text-cfo-ink"
                    >
                      {data.sheets.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </label>
                )}
              </div>

              {/* column mapping */}
              <div className="rounded-xl border border-cfo-line bg-white">
                <div className="flex items-center justify-between border-b border-cfo-line px-3 py-2">
                  <h3 className="text-[11px] font-bold uppercase tracking-[0.1em] text-cfo-ink">Column mapping</h3>
                  <span className="text-[10.5px] text-cfo-muted">Auto-detected from the header — change any field if it guessed wrong</span>
                </div>
                <div className="grid grid-cols-1 gap-x-4 gap-y-2 p-3 sm:grid-cols-2">
                  {CANONICAL.map((f) => {
                    const idx = mapping[f.key];
                    const mappedHeader = idx !== undefined && idx >= 0 ? data.columns[idx]?.header : '';
                    return (
                      <label key={f.key} className="flex items-center gap-2">
                        <span className="w-[86px] shrink-0 text-[10.5px] font-bold uppercase tracking-[0.08em] text-cfo-muted">
                          {f.label}{f.required && <span className="text-cfo-red">*</span>}
                        </span>
                        <select
                          value={idx ?? -1}
                          onChange={(e) => setMapping((p) => ({ ...p, [f.key]: Number(e.target.value) }))}
                          className={`h-8 min-w-0 flex-1 rounded-lg border px-2 text-[11.5px] text-cfo-ink ${mappedHeader ? 'border-cfo-line bg-white' : f.required ? 'border-cfo-red/40 bg-cfo-red-soft' : 'border-cfo-line bg-cfo-surface-2 text-cfo-muted'}`}
                        >
                          <option value={-1}>{f.required ? '— choose a column —' : '— not in this file —'}</option>
                          {data.columns.map((c) => (
                            <option key={c.index} value={c.index}>{c.header}{c.samples[0] ? ` · ${c.samples[0].slice(0, 24)}` : ''}</option>
                          ))}
                        </select>
                      </label>
                    );
                  })}
                </div>
                <p className="border-t border-cfo-line px-3 py-2 text-[10.5px] text-cfo-muted">
                  Use <strong>Debit + Credit</strong>, or a single signed <strong>Amount</strong> (negative = money out). Rows are re-read against this mapping when you import.
                </p>
              </div>

              {/* issues */}
              {(errors.length > 0 || warnings.length > 0) && (
                <div className="rounded-xl border border-cfo-line bg-white">
                  <div className="flex items-center justify-between border-b border-cfo-line px-3 py-2">
                    <h3 className="text-[11px] font-bold uppercase tracking-[0.1em] text-cfo-ink">Rows that need attention</h3>
                    <button type="button" onClick={() => setShowAllIssues((v) => !v)} className="text-[10.5px] font-semibold text-cfo-green hover:underline">
                      {showAllIssues ? 'Show fewer' : `Show all ${data.issues.length}`}
                    </button>
                  </div>
                  <ul className="divide-y divide-cfo-line/70">
                    {(showAllIssues ? data.issues : data.issues.slice(0, 6)).map((i, n) => (
                      <li key={n} className="flex items-start gap-2 px-3 py-2 text-[11.5px]">
                        {i.severity === 'error'
                          ? <BsXCircleFill size={12} className="mt-0.5 shrink-0 text-cfo-red" aria-hidden />
                          : <BsExclamationTriangleFill size={12} className="mt-0.5 shrink-0 text-cfo-orange" aria-hidden />}
                        <span className="shrink-0 font-mono text-[10.5px] text-cfo-muted">row {i.sheetRow}</span>
                        <span className={i.severity === 'error' ? 'text-cfo-red' : 'text-cfo-orange'}>{i.message}</span>
                      </li>
                    ))}
                  </ul>
                  {hasErrors && (
                    <p className="border-t border-cfo-line bg-cfo-orange-soft px-3 py-2 text-[10.5px] leading-relaxed text-cfo-orange">
                      Rows marked in red are left out of the import — the {data.accepted} clean rows still go in. Fix the spreadsheet and re-upload if you need them.
                    </p>
                  )}
                </div>
              )}

              {/* preview table */}
              <div className="overflow-hidden rounded-xl border border-cfo-line bg-white">
                <div className="flex items-center justify-between border-b border-cfo-line px-3 py-2">
                  <h3 className="text-[11px] font-bold uppercase tracking-[0.1em] text-cfo-ink">Preview</h3>
                  <span className="text-[10.5px] text-cfo-muted">
                    {data.rows.length > data.previewRows.length
                      ? `first ${data.previewRows.length} of ${data.accepted} rows — all ${data.accepted} will be imported`
                      : `${data.accepted} rows`}
                  </span>
                </div>
                <div className="max-h-[230px] overflow-auto">
                  <table className="w-full">
                    <thead className="sticky top-0 bg-cfo-surface-2">
                      <tr className="border-b border-cfo-line">
                        {['Date', 'Description', 'Reference', 'In / Out', 'Amount', 'Balance'].map((h) => (
                          <th key={h} className={`px-3 py-1.5 text-[9.5px] font-bold uppercase tracking-[0.1em] text-cfo-muted ${h === 'Amount' || h === 'Balance' ? 'text-right' : 'text-left'}`}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-cfo-line/60">
                      {data.previewRows.slice(0, 60).map((r, i) => (
                        <tr key={i} className="hover:bg-cfo-surface-2/50">
                          <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[10.5px] text-cfo-muted">{r.txDate}</td>
                          <td className="max-w-[220px] truncate px-3 py-1.5 text-[11px] text-cfo-ink" title={r.description}>{r.description}</td>
                          <td className="max-w-[100px] truncate px-3 py-1.5 font-mono text-[10.5px] text-cfo-muted">{r.reference ?? '—'}</td>
                          <td className="px-3 py-1.5">
                            <span className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide ${r.direction === 'INFLOW' ? 'bg-cfo-green-soft text-cfo-green' : 'bg-cfo-surface-2 text-cfo-muted'}`}>
                              {r.direction === 'INFLOW' ? 'Credit' : 'Debit'}
                            </span>
                          </td>
                          <td className={`whitespace-nowrap px-3 py-1.5 text-right font-mono text-[11px] font-semibold tabular-nums ${r.direction === 'INFLOW' ? 'text-cfo-green' : 'text-cfo-ink'}`}>
                            {r.direction === 'INFLOW' ? '+' : '−'}{fmt(r.amount)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono text-[10.5px] tabular-nums text-cfo-muted">
                            {r.runningBalance ? fmt(r.runningBalance) : '—'}
                          </td>
                        </tr>
                      ))}
                      {data.previewRows.length === 0 && (
                        <tr><td colSpan={6} className="px-3 py-6 text-center text-[11.5px] text-cfo-muted">No readable rows in this file.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* ---- step 3 · import ---- */}
              <div className="flex items-center gap-2 pt-1 text-[10.5px] font-bold uppercase tracking-[0.12em] text-cfo-muted">
                <span className="grid h-5 w-5 place-items-center rounded-full bg-cfo-navy text-white">3</span>
                Import into the ledger
                <span className="mx-1 h-px flex-1 bg-cfo-line" />
              </div>

              <FormShell action={importBankStatementAction} onSuccess={() => { setOpen(false); reset(); }} className="space-y-3">
                <input
                  type="hidden"
                  name="columnMap"
                  value={JSON.stringify({
                    date: columnMap.date ?? '', description: columnMap.description ?? '',
                    reference: columnMap.reference, debit: columnMap.debit, credit: columnMap.credit,
                    amount: columnMap.amount, balance: columnMap.balance,
                  })}
                />
                {/* The reviewed rows are re-sent verbatim so the import posts
                    exactly what the preview showed, independent of how the
                    file's header row was spelled. */}
                <input type="hidden" name="rowsJson" value={JSON.stringify(data.rows)} />

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Bank account this statement belongs to">
                    <Select name="bankAccountId" required value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)}>
                      <option value="" disabled>Select bank account…</option>
                      {banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                    </Select>
                  </Field>
                  <Field label="File name (for the audit trail)">
                    <TextInput name="fileName" value={fileName} onChange={(e) => setFileName(e.target.value)} placeholder="zenith-nov-2026.xlsx" />
                  </Field>
                </div>

                <label className="flex items-start gap-2 rounded-xl border border-cfo-line bg-cfo-surface-2/60 px-3 py-2 text-[11.5px] text-cfo-muted">
                  <input
                    type="checkbox"
                    checked={strictBalance}
                    onChange={(e) => { setStrictBalance(e.target.checked); if (file) void readFile(file, sheet, e.target.checked); }}
                    className="mt-0.5 h-3.5 w-3.5 accent-[#0C8838]"
                  />
                  <span>
                    <strong className="text-cfo-ink">Strict balance check</strong> — also reject any row whose running balance does not follow from the previous line.
                    {data.balanceChecked ? ' The file carries a balance column.' : ' This file has no balance column, so the check has nothing to compare.'}
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={!ready || data.accepted === 0}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-cfo-navy text-[13px] font-bold text-white transition-colors hover:bg-cfo-navy-2 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <BsLightningChargeFill size={13} aria-hidden />
                  Import {data.accepted} line{data.accepted === 1 ? '' : 's'}
                  {data.rejected > 0 ? ` · ${data.rejected} rejected row${data.rejected === 1 ? '' : 's'} skipped` : ''}
                </button>
                {!ready && (
                  <p className="text-center text-[11px] font-semibold text-cfo-red">
                    Map at least Date, Description and one of Debit / Credit / Amount to import.
                  </p>
                )}
                <p className="text-center text-[10.5px] leading-relaxed text-cfo-muted">
                  Duplicate protection: each line is fingerprinted (bank · date · direction · amount · reference) so re-uploading an overlapping statement never double-counts.
                </p>
              </FormShell>
            </>
          )}

          {!data && !busy && !error && (
            <div className="rounded-xl border border-cfo-line bg-cfo-surface-2/60 px-4 py-3 text-[11.5px] leading-relaxed text-cfo-muted">
              <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-ink">What the importer expects</p>
              <p>A header row anywhere in the first 20 rows containing <strong className="text-cfo-ink">Date</strong>,{' '}
                <strong className="text-cfo-ink">Description</strong>, and either <strong className="text-cfo-ink">Debit + Credit</strong> or a signed{' '}
                <strong className="text-cfo-ink">Amount</strong>. <strong className="text-cfo-ink">Reference</strong> and{' '}
                <strong className="text-cfo-ink">Balance</strong> are optional. Common bank names (Narration, Withdrawal, Deposit, Value Date, Particulars) are recognised automatically.
              </p>
            </div>
          )}
        </div>
      </SlideOverDrawer>
    </>
  );
}
