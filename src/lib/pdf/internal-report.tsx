import { Document, Text, View, StyleSheet } from '@react-pdf/renderer';

import { A4, BRAND_COLORS as C, LEGAL_ENTITY_NAME, LETTERHEAD_METRICS } from '@/lib/brand';
import PluckLetterheadPage, { pdfTable, pdfType } from '@/lib/pdf/PluckLetterheadPage';
import { PDF_FONT_MONO_STACK, PDF_FONT_SANS } from '@/lib/pdf/fonts';
import type { InternalReportModel } from '@/lib/pdf/reports';

/** Usable width of the content zone, in points. */
const PAGE_CONTENT_WIDTH = A4.width - LETTERHEAD_METRICS.paddingLeft - LETTERHEAD_METRICS.paddingRight;

const S = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  col: { flexGrow: 1, flexBasis: 0 },
  field: { marginBottom: 5 },
  label: { fontFamily: PDF_FONT_SANS, fontSize: 6.2, fontWeight: 600, letterSpacing: 0.5, color: '#5F6B57', textTransform: 'uppercase' },
  value: { fontFamily: PDF_FONT_SANS, fontSize: 7.8, color: '#14200D', marginTop: 1 },
  valueStrong: { fontFamily: PDF_FONT_SANS, fontSize: 7.8, fontWeight: 700, color: '#14200D', marginTop: 1 },
  section: { marginBottom: 8 },
  sectionTitle: { fontFamily: PDF_FONT_SANS, fontSize: 7.2, fontWeight: 700, letterSpacing: 0.7, color: C.forest800, marginBottom: 3, textTransform: 'uppercase' },
  kvRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2, borderBottomWidth: 0.3, borderBottomColor: '#E5E9E3' },
  kvValue: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 7.4, color: '#14200D', textAlign: 'right' },
  smallNote: { fontFamily: PDF_FONT_SANS, fontSize: 6.6, color: '#5F6B57', marginTop: 8, lineHeight: 1.4 },
});

function Field({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={S.field}>
      <Text style={S.label}>{label}</Text>
      <Text style={strong ? S.valueStrong : S.value}>{value}</Text>
    </View>
  );
}

/**
 * Column layout: widths that always fit the content zone, measured per glyph.
 *
 * Two rules drive this, both learned from a 7-column NGN ledger that printed
 * badly:
 *
 *  1. A money figure must never wrap. Numeric columns are mono/tabular, so
 *     their width is measured exactly — glyph by glyph, because the Naira sign
 *     (U+20A6) is not in JetBrains Mono and is served by the wider sans
 *     fallback.
 *  2. A reference like `Inv-2025-0002` has no space to break at (hyphenation is
 *     off so references are never split), so it overflows any column narrower
 *     than the token itself. Every column therefore gets a floor of its widest
 *     unbreakable token; leftover width is shared out by preference.
 */
const MONO_ADVANCE = 0.6; // JetBrains Mono advance / em (hmtx 600 / 1000 upem)
const FALLBACK_ADVANCE = 0.752; // Jakarta advance for glyphs mono lacks (₦)
const NUMERIC_FONT_SIZE = 7.4;
const CELL_FONT_SIZE = 7.4;
const HEADER_FONT_SIZE = 6.6;
const CELL_PADDING = 10; // paddingHorizontal 5 + 5

const PUNCTUATION = ['.', ',', ':', ';', "'", '|', '!', '-', '/', ')', '('].join('');

/** Glyph-class advances for Plus Jakarta Sans (measured from its hmtx). */
function sansAdvance(ch: string): number {
  if (ch === ' ') return 0.17;
  if (ch >= '0' && ch <= '9') return 0.592;
  if (ch >= 'A' && ch <= 'Z') return 0.667;
  if (ch >= 'a' && ch <= 'z') return 0.54;
  if (PUNCTUATION.includes(ch)) return 0.28;
  return 0.42;
}

function sansTextWidth(text: string, fontSize: number): number {
  let em = 0;
  for (const ch of text) em += sansAdvance(ch);
  return em * fontSize;
}

function monoTextWidth(text: string): number {
  let em = 0;
  for (const ch of text) em += ch === '₦' ? FALLBACK_ADVANCE : MONO_ADVANCE;
  return em * NUMERIC_FONT_SIZE;
}

export function columnWidths(
  columns: Array<{ key: string; header: string; num: boolean }>,
  rows: Array<Record<string, string>>,
  available: number,
): number[] {
  const measure = (col: { key: string; num: boolean }, text: string) =>
    col.num ? monoTextWidth(text) : sansTextWidth(text, CELL_FONT_SIZE);

  // Floor: widest unbreakable token (plus the header word, which also cannot
  // break mid-word at this size).
  const floor = columns.map((col) => {
    const tokens = rows.flatMap((row) => (row[col.key] ?? '').split(/\s+/));
    const headerTokens = col.header.split(/\s+/);
    const widestToken = Math.max(
      ...tokens.map((t) => measure(col, t)),
      ...headerTokens.map((t) => sansTextWidth(t, HEADER_FONT_SIZE)),
      0,
    );
    // 1 pt of headroom: a rounded-up advance that lands a hair under the true
    // glyph width makes react-pdf wrap the token onto a second line.
    return Math.ceil(widestToken + CELL_PADDING) + 1;
  });

  // Preference: the widest full cell, so short columns stay short.
  const preferred = columns.map((col, ci) =>
    Math.ceil(
      Math.max(
        rows.reduce((max, row) => Math.max(max, measure(col, row[col.key] ?? '')), 0),
        sansTextWidth(col.header, HEADER_FONT_SIZE),
        floor[ci]! - CELL_PADDING,
      ) + CELL_PADDING,
    ),
  );

  const floorTotal = floor.reduce((a, b) => a + b, 0);
  const prefTotal = preferred.reduce((a, b) => a + b, 0);

  // Everything fits at preference: hand it out as-is.
  if (prefTotal <= available) {
    const extra = available - prefTotal;
    return preferred.map((w, ci) => w + (extra * w) / prefTotal);
  }

  // Not enough room: start at the floors and share the slack by preference.
  // Money columns are sacred — shrinking one below its measured figure re-creates
  // the mid-number wrap this whole function exists to prevent. If the floors do
  // not fit, the TEXT columns absorb the squeeze: a long creditor name wraps on
  // its spaces and its longest token is clipped only in the pathological
  // many-columns case.
  if (floorTotal >= available) {
    const numericTotal = columns.reduce((total, col, ci) => total + (col.num ? floor[ci]! : 0), 0);
    const textTotal = floorTotal - numericTotal;
    const textSpace = available - numericTotal;
    if (textSpace > 0 && textTotal > 0) {
      const textScale = textSpace / textTotal;
      return floor.map((w, ci) => (columns[ci]!.num ? w : w * textScale));
    }
    // Pathological: the money columns alone are wider than the page. Scale
    // everything rather than print outside the margin.
    const scale = available / floorTotal;
    return floor.map((w) => w * scale);
  }
  const slack = available - floorTotal;
  const weightTotal = preferred.reduce((a, b, ci) => a + Math.max(b - floor[ci]!, 0), 0) || 1;
  return preferred.map(
    (w, ci) => floor[ci]! + (slack * Math.max(w - floor[ci]!, 0)) / weightTotal,
  );
}

/**
 * One table block on the letterhead: a fixed header row repeated at every page
 * break, then the body rows. Every cell is a hard width (see `columnWidths`),
 * so no flex negotiation can steal room from a money column and wrap the
 * figure mid-number.
 */
function ReportTable({
  columns,
  rows,
}: {
  columns: Array<{ key: string; header: string; num: boolean }>;
  rows: Array<Record<string, string>>;
}) {
  const widths = columnWidths(columns, rows, PAGE_CONTENT_WIDTH);
  const cellLayout = (ci: number) => ({ width: widths[ci]!, flexGrow: 0, flexShrink: 0 });
  return (
    <View style={{ marginTop: 4 }}>
      <View style={pdfTable.headRow} fixed>
        {columns.map((col, ci) => (
          <Text
            key={col.key}
            style={[
              pdfTable.headCell,
              cellLayout(ci),
              { textAlign: col.num ? 'right' : 'left' },
            ]}
          >
            {col.header}
          </Text>
        ))}
      </View>
      {rows.map((row, ri) => (
        <View key={ri} style={ri % 2 === 0 ? pdfTable.bodyRow : pdfTable.bodyRowAlt} wrap={false}>
          {columns.map((col, ci) => (
            <Text
              key={col.key}
              style={[col.num ? pdfTable.bodyCellNum : pdfTable.bodyCell, cellLayout(ci)]}
            >
              {row[col.key] ?? '—'}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

/**
 * One internal operational document printed on Pluck Agro stationery.
 *
 * It takes an `InternalReportModel` (already loaded from the same ledger query
 * the screen uses), so the PDF and the on-screen page cannot disagree. The
 * letterhead page reserves the header/footer bands; a long table paginates
 * rather than printing under the ribbon.
 */
export default function InternalReportPdf({ report }: { report: InternalReportModel }) {
  return (
    <Document
      title={`${LEGAL_ENTITY_NAME} — ${report.title}`}
      author={LEGAL_ENTITY_NAME}
      subject={report.title}
      creator={LEGAL_ENTITY_NAME}
    >
      <PluckLetterheadPage docType={report.title.toUpperCase()} reference={report.reference} date={report.period}>
        {report.subtitle && <Text style={[pdfType.paragraph, { marginBottom: 8 }]}>{report.subtitle}</Text>}

        {/* Meta band */}
        {report.meta.length > 0 && (
          <View style={S.row} wrap={false}>
            {report.meta.slice(0, 4).map((m) => (
              <View key={m.label} style={S.col}>
                <Field label={m.label} value={m.value} />
              </View>
            ))}
          </View>
        )}

        {/* Named sections */}
        {report.sections.map((section) => (
          <View key={section.title} style={S.section} wrap={false}>
            <Text style={S.sectionTitle}>{section.title}</Text>
            {section.rows.map((row) => (
              <View key={row.label} style={S.kvRow}>
                <Text style={S.label}>{row.label}</Text>
                <Text style={[S.kvValue, row.strong ? { fontWeight: 700 } : {}]}>{row.value}</Text>
              </View>
            ))}
          </View>
        ))}

        {/* Table */}
        {report.table && report.table.columns.length > 0 && (
          <ReportTable columns={report.table.columns} rows={report.table.rows} />
        )}

        {/* Additional captioned tables (e.g. the waste-by-grade breakdown) */}
        {report.extraTables?.map((block, index) => (
          block.columns.length > 0 ? (
            <View key={block.title ?? `extra-${index}`} style={{ marginTop: 12 }}>
              {block.title && <Text style={S.sectionTitle}>{block.title}</Text>}
              <ReportTable columns={block.columns} rows={block.rows} />
            </View>
          ) : null
        ))}

        {/* Signature lines. `payload.signatures` are ROLE labels ("Loader",
            "Driver", "Receiver"), not people — each is a wet-signature line the
            named party signs on paper, never a named signatory block. */}
        {report.signatures && report.signatures.length > 0 && (
          <View style={{ marginTop: 30, flexDirection: 'row', gap: 18 }} wrap={false}>
            {report.signatures.map((label) => (
              <View key={label} style={{ flex: 1 }}>
                <View style={{ borderTopWidth: 0.75, borderTopColor: C.forest800, paddingTop: 3 }}>
                  <Text style={[S.label, { marginTop: 0 }]}>{label}</Text>
                </View>
                <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 6.6, color: '#8B948B', marginTop: 10 }}>
                  Signature / Date
                </Text>
              </View>
            ))}
          </View>
        )}
        <Text style={{ fontFamily: PDF_FONT_MONO_STACK, fontSize: 6, color: '#8B948B', marginTop: 14 }}>
          FOR: {LEGAL_ENTITY_NAME}
        </Text>

        <Text style={S.smallNote}>
          Prepared from the live ledger. {/\d/.test(report.reference) ? `Reference ${report.reference}.` : report.reference + '.'}{' '}
          Legally binding only when signed and stamped.
        </Text>
      </PluckLetterheadPage>
    </Document>
  );
}
