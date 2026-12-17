import { Document, Text, View, StyleSheet } from '@react-pdf/renderer';

import { BRAND_COLORS as C, LEGAL_ENTITY_NAME } from '@/lib/brand';
import type {
  ExportSheet,
  InvoiceSheet,
  PackingSlipSheet,
  ShipmentAcknowledgmentSheet,
  WireTransferSheet,
} from '@/lib/documents/export-sheet';
import AuthorizedSignatoryBlock from '@/lib/pdf/AuthorizedSignatoryBlock';
import PluckLetterheadPage, { pdfTable, pdfType } from '@/lib/pdf/PluckLetterheadPage';
import { PDF_FONT_MONO_STACK, PDF_FONT_SANS } from '@/lib/pdf/fonts';

/**
 * ============================================================================
 *  EXPORT DOSSIER PDF — the four customer-facing PO documents
 *  ---------------------------------------------------------------------------
 *  Prints the SAME `ExportSheet` objects the screen renders
 *  (`src/lib/documents/export-sheets.ts`). Nothing is recomputed here: every
 *  figure — bags, net/gross weight, grand total, words line, bank coordinates —
 *  arrives pre-computed and pre-formatted from the builder, so a PDF and the
 *  HTML sheet cannot disagree.
 *
 *  One document, one or more pages, all on `PluckLetterheadPage` stationery.
 * ============================================================================
 */

const S = StyleSheet.create({
  row: { flexDirection: 'row' },
  col: { flexGrow: 1, flexBasis: 0 },
  card: { borderWidth: 0.5, borderColor: '#DDE3DA', borderRadius: 3, padding: 8, backgroundColor: '#FFFFFF' },
  metaWell: { borderWidth: 0.5, borderColor: '#DDE3DA', borderRadius: 3, padding: 8, backgroundColor: C.surfaceSubtle },
  partyName: { fontFamily: PDF_FONT_SANS, fontSize: 8.4, fontWeight: 700, color: '#111827', marginBottom: 2 },
  lines: { fontFamily: PDF_FONT_SANS, fontSize: 7.4, color: '#374151', lineHeight: 1.45 },
  kvLabel: { fontFamily: PDF_FONT_SANS, fontSize: 6.2, fontWeight: 600, letterSpacing: 0.4, color: '#6B7280', textTransform: 'uppercase' },
  kvValue: { fontFamily: PDF_FONT_SANS, fontSize: 7.8, color: '#111827', marginTop: 1 },
  kvValueMono: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 7.8, color: '#111827', marginTop: 1 },
  heading: { fontFamily: PDF_FONT_SANS, fontSize: 13, fontWeight: 700, letterSpacing: 0.4, color: C.forest800, marginBottom: 2 },
  subject: { fontFamily: PDF_FONT_SANS, fontSize: 8.6, fontWeight: 700, color: '#111827', marginBottom: 8 },
  para: { fontFamily: PDF_FONT_SANS, fontSize: 8.4, lineHeight: 1.55, color: '#1F2937', marginBottom: 6 },
  totalRow: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', paddingVertical: 3 },
  totalLabel: { fontFamily: PDF_FONT_SANS, fontSize: 7.6, color: '#4B5563', marginRight: 10 },
  totalValue: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 8, color: '#111827', width: 90, textAlign: 'right' },
  grandBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: C.forest800,
    borderRadius: 3,
    paddingVertical: 7,
    paddingHorizontal: 8,
    marginTop: 4,
  },
  grandLabel: { fontFamily: PDF_FONT_SANS, fontSize: 8, fontWeight: 700, letterSpacing: 0.6, color: '#FFFFFF' },
  grandValue: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 11, fontWeight: 700, color: '#FFFFFF' },
  wordsLine: { fontFamily: PDF_FONT_SANS, fontSize: 7.2, color: '#374151', marginTop: 5, letterSpacing: 0.2 },
  termsBox: { borderWidth: 0.5, borderColor: '#DDE3DA', borderRadius: 3, padding: 8, marginTop: 12, backgroundColor: '#FCFDFB' },
  termsTitle: { fontFamily: PDF_FONT_SANS, fontSize: 7, fontWeight: 700, letterSpacing: 0.6, color: C.forest800, marginBottom: 4, textTransform: 'uppercase' },
  termLine: { fontFamily: PDF_FONT_SANS, fontSize: 6.8, color: '#374151', lineHeight: 1.5 },
  checkLine: { fontFamily: PDF_FONT_SANS, fontSize: 7.6, color: '#111827', lineHeight: 1.7 },
});

/** Join an ExportParty's name + address lines for the addressee block. */
function PartyCard({ name, lines }: { name: string; lines: string[] }) {
  return (
    <View style={S.card}>
      <Text style={S.partyName}>{name}</Text>
      {lines.map((line, i) => (
        <Text key={i} style={S.lines}>{line}</Text>
      ))}
    </View>
  );
}

function KeyValue({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <View style={{ marginBottom: 5 }}>
      <Text style={S.kvLabel}>{label}</Text>
      <Text style={mono ? S.kvValueMono : S.kvValue}>{value}</Text>
    </View>
  );
}

/** Sum a net + tare gross pair already formatted by the builder. */
function packingCols(): string[] {
  return ['S/N', 'DESCRIPTION', 'QTY/BAGS', 'NET WT (KG)', 'GROSS WT (KG)'];
}

function InvoicePage({ sheet }: { sheet: InvoiceSheet }) {
  const isApproved = sheet.signatory.name !== '' && sheet.totalInWords !== '';
  return (
    <PluckLetterheadPage
      docType="COMMERCIAL INVOICE"
      reference={sheet.details[0]?.value ?? '—'}
      date={sheet.details[1]?.value ?? '—'}
    >
      {/* Metadata band: bill to · ship to · invoice details */}
      <View style={[S.row, { gap: 8, marginBottom: 12 }]}>
        <View style={S.col}>
          <Text style={pdfType.label}>Bill To</Text>
          <View style={{ marginTop: 3 }}><PartyCard {...sheet.billTo} /></View>
        </View>
        <View style={S.col}>
          <Text style={pdfType.label}>Ship To</Text>
          <View style={{ marginTop: 3 }}><PartyCard {...sheet.shipTo} /></View>
        </View>
        <View style={[S.col, S.metaWell]}>
          <Text style={pdfType.label}>Invoice Details</Text>
          {sheet.details.map((d) => (
            <View key={d.label} style={{ marginTop: 4 }}>
              <Text style={S.kvLabel}>{d.label}</Text>
              <Text style={S.kvValueMono}>{d.value}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* Line table */}
      <View style={pdfTable.headRow}>
        <Text style={[pdfTable.headCell, { flex: 3.2 }]}>DESCRIPTION</Text>
        <Text style={[pdfTable.headCell, { flex: 1.3, textAlign: 'right' }]}>QUANTITY</Text>
        <Text style={[pdfTable.headCell, { flex: 1.1, textAlign: 'right' }]}>UNIT PRICE</Text>
        <Text style={[pdfTable.headCell, { flex: 1.3, textAlign: 'right' }]}>AMOUNT</Text>
      </View>
      <View style={pdfTable.bodyRow}>
        <View style={{ flex: 3.2, paddingVertical: 5, paddingHorizontal: 5 }}>
          {sheet.line.description.map((line, i) => (
            <Text key={i} style={[pdfTable.bodyCell, { paddingVertical: 1, fontWeight: i === 0 ? 700 : 400 }]}>{line}</Text>
          ))}
        </View>
        <Text style={[pdfTable.bodyCellNum, { flex: 1.3 }]}>{sheet.line.quantity}</Text>
        <Text style={[pdfTable.bodyCellNum, { flex: 1.1 }]}>{sheet.line.unitPrice}</Text>
        <Text style={[pdfTable.bodyCellNum, { flex: 1.3 }]}>{sheet.line.amount}</Text>
      </View>

      {/* Totals */}
      <View style={{ alignItems: 'flex-end', marginTop: 10 }}>
        <View style={{ width: 220 }}>
          {sheet.totals
            .filter((t) => t.emphasis !== 'grand')
            .map((t) => (
              <View key={t.label} style={S.totalRow}>
                <Text style={S.totalLabel}>{t.label}</Text>
                <Text style={S.totalValue}>{t.value}</Text>
              </View>
            ))}
        </View>
      </View>

      {sheet.totals
        .filter((t) => t.emphasis === 'grand')
        .map((t) => (
          <View key={t.label} style={S.grandBar}>
            <Text style={S.grandLabel}>{t.label}</Text>
            <Text style={S.grandValue}>{`${t.value} ${sheet.currency}`}</Text>
          </View>
        ))}
      <Text style={S.wordsLine}>{sheet.totalInWords}</Text>

      {/* Terms */}
      <View style={S.termsBox} wrap={false}>
        <Text style={S.termsTitle}>Terms &amp; Conditions</Text>
        {sheet.terms.map((term, i) => (
          <Text key={i} style={S.termLine}>{`${i + 1}. ${term}`}</Text>
        ))}
      </View>

      <AuthorizedSignatoryBlock
        name={sheet.signatory.name}
        title={sheet.signatory.role}
        isApproved={isApproved}
        verification={`Ref ${sheet.details[0]?.value ?? ''} · ${LEGAL_ENTITY_NAME}`}
      />
    </PluckLetterheadPage>
  );
}

function PackingSlipPage({ sheet }: { sheet: PackingSlipSheet }) {
  return (
    <PluckLetterheadPage docType="EXPORT PACKING SLIP" reference={sheet.reference} date={sheet.summary[0]?.value ?? '—'}>
      <View style={[S.row, { gap: 8, marginBottom: 12 }]}>
        <View style={S.col}>
          <Text style={pdfType.label}>Consignee / Buyer</Text>
          <View style={{ marginTop: 3 }}><PartyCard {...sheet.consignee} /></View>
        </View>
        <View style={[S.col, S.metaWell]}>
          <Text style={pdfType.label}>Logistics Summary</Text>
          {sheet.summary.map((item) => (
            <View key={item.label} style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}>
              <Text style={S.kvLabel}>{item.label}</Text>
              <Text style={S.kvValueMono}>{item.value}</Text>
            </View>
          ))}
        </View>
      </View>

      <Text style={S.para}>{sheet.narrative}</Text>

      <View style={pdfTable.headRow}>
        {sheet.columns.map((c, i) => (
          <Text key={c} style={[pdfTable.headCell, { flex: [0.5, 2.6, 1.1, 1.2, 1.3][i] ?? 1, textAlign: i >= 2 ? 'right' : 'left' }]}>{c}</Text>
        ))}
      </View>
      {sheet.rows.map((row, ri) => (
        <View key={ri} style={ri % 2 === 0 ? pdfTable.bodyRow : pdfTable.bodyRowAlt}>
          {row.map((cell, ci) => (
            <Text key={ci} style={[ci >= 2 ? pdfTable.bodyCellNum : pdfTable.bodyCell, { flex: [0.5, 2.6, 1.1, 1.2, 1.3][ci] ?? 1 }]}>{cell}</Text>
          ))}
        </View>
      ))}
      {/* Tonnage total row: label spans the first two columns */}
      <View style={pdfTable.totalRow}>
        <Text style={[pdfTable.totalCell, { flex: 3.1 }]}>{sheet.tonnageTotals.label}</Text>
        <Text style={[pdfTable.totalCellNum, { flex: 1.1 }]}>{sheet.tonnageTotals.net}</Text>
        <Text style={[pdfTable.totalCellNum, { flex: 1.3, paddingLeft: 0 }]}>{sheet.tonnageTotals.gross}</Text>
      </View>

      <AuthorizedSignatoryBlock
        name={sheet.signatory.name}
        title={sheet.signatory.role}
        isApproved
        verification={`Ref ${sheet.reference} · ${LEGAL_ENTITY_NAME}`}
      />
    </PluckLetterheadPage>
  );
}

function WireTransferPage({ sheet }: { sheet: WireTransferSheet }) {
  return (
    <PluckLetterheadPage docType="WIRE TRANSFER INSTRUCTIONS" reference={sheet.dateline[1]?.value ?? '—'} date={sheet.dateline[0]?.value ?? '—'}>
      <View style={{ marginBottom: 8 }}>
        <Text style={S.partyName}>{sheet.addressee.name}</Text>
        {sheet.addressee.lines.map((line, i) => (
          <Text key={i} style={S.lines}>{line}</Text>
        ))}
      </View>

      <Text style={S.subject}>{sheet.subject}</Text>
      <Text style={[S.para, { marginBottom: 2 }]}>{sheet.salutation}</Text>
      {sheet.paragraphs.map((p, i) => (
        <Text key={i} style={S.para}>{p}</Text>
      ))}

      {/* Two-column banking coordinates */}
      <View style={{ borderWidth: 0.5, borderColor: '#DDE3DA', borderRadius: 3, marginTop: 6 }}>
        <View style={{ backgroundColor: C.forest800, paddingVertical: 5, paddingHorizontal: 8, borderTopLeftRadius: 3, borderTopRightRadius: 3 }}>
          <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 7, fontWeight: 700, letterSpacing: 0.5, color: '#FFFFFF' }}>BANKING COORDINATES</Text>
        </View>
        {sheet.coordinates.map((item, idx) => (
          <View
            key={item.label}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              paddingVertical: 5,
              paddingHorizontal: 8,
              borderBottomWidth: idx === sheet.coordinates.length - 1 ? 0 : 0.4,
              borderBottomColor: '#E5E9E3',
              backgroundColor: item.label.startsWith('TOTAL') ? C.surfaceSubtle : '#FFFFFF',
            }}
            wrap={false}
          >
            <Text style={[S.kvLabel, { flex: 1.1 }]}>{item.label}</Text>
            <Text style={[S.kvValueMono, item.label.startsWith('TOTAL') ? { fontWeight: 700, color: C.forest800, fontSize: 9 } : {}, { flex: 2 }]}>{item.value}</Text>
          </View>
        ))}
      </View>

      <AuthorizedSignatoryBlock
        name={sheet.signatory.name}
        title={sheet.signatory.role}
        isApproved
        verification={`Ref ${sheet.dateline[1]?.value ?? ''} · ${LEGAL_ENTITY_NAME}`}
      />
    </PluckLetterheadPage>
  );
}

function AcknowledgmentPage({ sheet }: { sheet: ShipmentAcknowledgmentSheet }) {
  return (
    <PluckLetterheadPage
      docType="SHIPMENT ACKNOWLEDGMENT"
      reference={sheet.subject.replace(/^RE:\s*SHIPMENT ACKNOWLEDGMENT\s*-\s*ORDER REF:\s*/i, '')}
      date={sheet.dateLine}
    >
      <View style={{ marginBottom: 8 }}>
        <Text style={S.partyName}>{sheet.consignee.name}</Text>
        {sheet.consignee.lines.map((line, i) => (
          <Text key={i} style={S.lines}>{line}</Text>
        ))}
      </View>

      <Text style={S.subject}>{sheet.subject}</Text>
      <Text style={[S.para, { marginBottom: 2 }]}>{sheet.salutation}</Text>
      {sheet.paragraphs.map((p, i) => (
        <Text key={i} style={S.para}>{p}</Text>
      ))}

      <View style={S.termsBox} wrap={false}>
        <Text style={S.termsTitle}>{sheet.documentsHeading}</Text>
        {sheet.documents.map((doc, i) => (
          <Text key={i} style={S.checkLine}>{`${i + 1}. ${doc}`}</Text>
        ))}
      </View>

      <AuthorizedSignatoryBlock
        name={sheet.signatory.name}
        title={sheet.signatory.role}
        isApproved
        verification={`Ref ${sheet.subject.replace(/^RE:\s*SHIPMENT ACKNOWLEDGMENT\s*-\s*ORDER REF:\s*/i, '')} · ${LEGAL_ENTITY_NAME}`}
      />
    </PluckLetterheadPage>
  );
}

/** Dispatch a sheet to its page. */
function SheetPage({ sheet }: { sheet: ExportSheet }) {
  switch (sheet.kind) {
    case 'invoice':
      return <InvoicePage sheet={sheet} />;
    case 'packing-slip':
      return <PackingSlipPage sheet={sheet} />;
    case 'wire-transfer':
      return <WireTransferPage sheet={sheet} />;
    case 'export-order':
      return <AcknowledgmentPage sheet={sheet} />;
  }
}

export function ExportDossierPdf({ sheets }: { sheets: ExportSheet[] }) {
  return (
    <Document
      title={`${LEGAL_ENTITY_NAME} — Export Dossier`}
      author={LEGAL_ENTITY_NAME}
      subject="Commercial export documents"
      creator={LEGAL_ENTITY_NAME}
    >
      {sheets.map((sheet, i) => (
        <SheetPage key={i} sheet={sheet} />
      ))}
    </Document>
  );
}

export default ExportDossierPdf;
