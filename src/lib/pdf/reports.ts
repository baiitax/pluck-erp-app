/**
 * ============================================================================
 *  INTERNAL REPORT CATALOGUE — the ERP's own documents, as data
 *  ---------------------------------------------------------------------------
 *  The internal reports (GRN, exit permit, waybill, daily log, supplier ledger,
 *  payable ledger, investment report) are described in `src/lib/documents/
 *  registry.ts` and loaded by `loadDocument()`. They all resolve to the same
 *  `DocumentPayload` shape, which is what this report builder reads.
 *
 *  This module is pure: it turns an already-loaded payload into a stable report
 *  model (rows, columns, meta), so a PDF renderer can lay it out without
 *  knowing anything about the source document.
 * ============================================================================
 */

import type { DocumentPayload } from '@/lib/documents/loaders';
import type { DocType } from '@/lib/documents/loaders';

/** A single rendered column of an internal report table. */
export interface InternalReportColumn {
  key: string;
  header: string;
  num: boolean;
}

/** A single rendered row of an internal report table, already as strings. */
export type InternalReportRow = Record<string, string>;

/** The complete shape one internal-report page needs. */
export interface InternalReportModel {
  /** Human title, e.g. "Goods received note". */
  title: string;
  /** Document reference, e.g. "STCK-…" or "PO-26-12897/0". */
  reference: string;
  /** Reporting period / date line, e.g. "01 Apr 2026". */
  period: string;
  /** Optional sub-line, e.g. "Supplier ledger — advances vs deliveries". */
  subtitle?: string;
  /** Header meta pairs, in order. */
  meta: Array<{ label: string; value: string }>;
  /** Named groups of label/value pairs, rendered as sectioned blocks. */
  sections: Array<{ title: string; rows: Array<{ label: string; value: string; strong?: boolean }> }>;
  /** Optional tabular body. */
  table?: { columns: InternalReportColumn[]; rows: InternalReportRow[] };
  /** Additional captioned tables below the primary one (e.g. the waste-by-grade breakdown). */
  extraTables?: Array<{ title?: string; columns: InternalReportColumn[]; rows: InternalReportRow[] }>;
  /** Signature labels, rendered as prepared/approved lines. */
  signatures?: string[];
}

/** Convert a loaded document payload to the internal report model. */
/** First `dd/mm/yyyy` (or `dd Mon yyyy`) date found in a string, if any. */
function findDate(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const numeric = text.match(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/);
  if (numeric) return numeric[0];
  return text.match(/\b\d{1,2} [A-Z][a-z]{2} \d{4}\b/)?.[0];
}

export function modelFromPayload(payload: DocumentPayload): InternalReportModel {
  const columns = payload.table
    ? payload.table.columns.map((c) => ({ key: c.key, header: c.header, num: Boolean(c.num) }))
    : undefined;
  // The period line must be a DATE. Some payloads (the payable ledger) carry a
  // sentence as their reference, and echoing it back as the date printed the
  // same string twice in the header. Fall back to a date inside the subtitle,
  // and leave the line empty rather than repeating the reference.
  const metaDate = payload.meta.find((m) => /date|period/i.test(m.label))?.value;
  const period = metaDate && metaDate !== payload.reference
    ? metaDate
    : findDate(payload.subtitle) ?? '';
  return {
    title: payload.title,
    reference: payload.reference,
    period,
    subtitle: payload.subtitle,
    meta: payload.meta,
    sections: payload.sections.map((s) => ({
      title: s.title,
      rows: s.rows.map((r) => ({ label: r.label, value: r.value, strong: r.strong })),
    })),
    table: payload.table && columns ? { columns, rows: payload.table.rows } : undefined,
    extraTables: payload.extraTables && payload.extraTables.length > 0
      ? payload.extraTables.map((block) => ({
          title: block.title,
          columns: block.columns.map((c) => ({ key: c.key, header: c.header, num: Boolean(c.num) })),
          rows: block.rows,
        }))
      : undefined,
    signatures: payload.signatures,
  };
}

/** Document types whose bodies are internal (not the 4 customer export sheets). */
export const INTERNAL_DOC_TYPES: readonly DocType[] = [
  'grn',
  'exit-permit',
  'waybill',
  'daily-log',
  'supplier-ledger',
  'payable-ledger',
  'investment-report',
  'farm-house-financial-pack',
  'flock-batch-lifecycle',
  'farm-gate-invoice-waybill',
] as const;
