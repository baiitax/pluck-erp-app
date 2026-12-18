import { Document, Text, View } from '@react-pdf/renderer';

import { LEGAL_ENTITY_NAME } from '@/lib/brand';
import PluckLetterheadPage, { pdfTable, pdfType } from '@/lib/pdf/PluckLetterheadPage';
import { PDF_FONT_MONO_STACK, PDF_FONT_SANS } from '@/lib/pdf/fonts';
import type { InternalReportModel } from '@/lib/pdf/reports';
import { A4, LETTERHEAD_METRICS } from '@/lib/brand';

const PAGE_CONTENT_WIDTH = A4.width - LETTERHEAD_METRICS.paddingLeft - LETTERHEAD_METRICS.paddingRight;

/** A sectioned block of label/value pairs (totals, proving identities). */
export interface AccountingPdfSection {
  title: string;
  rows: Array<{ label: string; value: string; strong?: boolean }>;
}

/** The complete model for one accounting PDF on Pluck Agro letterhead. */
export interface AccountingPdfModel {
  /** e.g. "TRIAL BALANCE", "BANK RECONCILIATION CERTIFICATE". */
  docType: string;
  reference: string;
  date: string;
  /** Optional intro paragraph. */
  blurb?: string;
  meta: Array<{ label: string; value: string }>;
  sections?: AccountingPdfSection[];
  table?: InternalReportModel['table'];
  /** A green/red proving badge (e.g. "Dr = Cr ✓" or "Difference ₦0.00"). */
  proof?: { label: string; ok: boolean };
  signatures?: string[];
}

/**
 * One accounting report printed on Pluck Agro stationery. It receives the same
 * numbers the on-screen statement computes (built from the same engine call),
 * so the PDF and the page cannot disagree.
 */
export default function AccountingReportPdf({ model }: { model: AccountingPdfModel }) {
  return (
    <Document title={`${LEGAL_ENTITY_NAME} — ${model.docType}`} author={LEGAL_ENTITY_NAME} subject={model.docType} creator={LEGAL_ENTITY_NAME}>
      <PluckLetterheadPage docType={model.docType} reference={model.reference} date={model.date}>
        {model.blurb && <Text style={[pdfType.paragraph, { marginBottom: 8 }]}>{model.blurb}</Text>}

        {model.proof && (
          <View style={{ flexDirection: 'row', marginBottom: 8, padding: 6, borderRadius: 3, backgroundColor: model.proof.ok ? '#EAF7EF' : '#FDECEC', borderWidth: 0.5, borderColor: model.proof.ok ? '#0C8838' : '#C0392B' }}>
            <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 7.6, fontWeight: 700, color: model.proof.ok ? '#0C8838' : '#C0392B' }}>{model.proof.label}</Text>
          </View>
        )}

        {model.meta.length > 0 && (
          <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }} wrap={false}>
            {model.meta.slice(0, 4).map((m) => (
              <View key={m.label} style={{ flexGrow: 1, flexBasis: 0 }}>
                <Text style={pdfType.label}>{m.label}</Text>
                <Text style={pdfType.value}>{m.value}</Text>
              </View>
            ))}
          </View>
        )}

        {model.sections?.map((section) => (
          <View key={section.title} style={{ marginBottom: 8 }} wrap={false}>
            <Text style={pdfType.sectionTitle}>{section.title}</Text>
            {section.rows.map((row) => (
              <View key={row.label} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2, borderBottomWidth: 0.3, borderBottomColor: '#E5E9E3' }}>
                <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 7.6, color: '#14200D' }}>{row.label}</Text>
                <Text style={{ fontFamily: PDF_FONT_MONO_STACK, fontSize: 7.4, color: '#14200D', fontWeight: row.strong ? 700 : 400 }}>{row.value}</Text>
              </View>
            ))}
          </View>
        ))}

        {model.table && model.table.columns.length > 0 && (
          <View style={{ marginTop: 4 }}>
            <View style={pdfTable.headRow} fixed>
              {model.table.columns.map((col) => (
                <Text key={col.key} style={[pdfTable.headCell, { flexGrow: 1, flexBasis: 0, textAlign: col.num ? 'right' : 'left' }]}>{col.header}</Text>
              ))}
            </View>
            {model.table.rows.map((row, ri) => (
              <View key={ri} style={ri % 2 === 0 ? pdfTable.bodyRow : pdfTable.bodyRowAlt} wrap={false}>
                {model.table!.columns.map((col) => (
                  <Text key={col.key} style={[col.num ? pdfTable.bodyCellNum : pdfTable.bodyCell, { flexGrow: 1, flexBasis: 0 }]}>{row[col.key] ?? '—'}</Text>
                ))}
              </View>
            ))}
          </View>
        )}

        {model.signatures && model.signatures.length > 0 && (
          <View style={{ flexDirection: 'row', gap: 16, marginTop: 20 }} wrap={false}>
            {model.signatures.map((sig) => (
              <View key={sig} style={{ flexGrow: 1, flexBasis: 0 }}>
                <View style={{ borderTopWidth: 0.6, borderTopColor: '#111C09', paddingTop: 3, marginTop: 24 }}>
                  <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 7, fontWeight: 700, color: '#111C09' }}>{sig}</Text>
                </View>
              </View>
            ))}
          </View>
        )}
        <View style={{ height: 1, width: PAGE_CONTENT_WIDTH }} />
      </PluckLetterheadPage>
    </Document>
  );
}
