import { Document, StyleSheet, Text, View } from '@react-pdf/renderer';

import { BRAND_COLORS as C, A4 } from '@/lib/brand';
import { PDF_FONT_MONO_STACK, PDF_FONT_SANS } from '@/lib/pdf/fonts';
import PluckLetterheadPdfPage from '@/lib/pdf/PluckLetterheadPdfPage';
import type { BankInstructionDocumentModel } from '@/lib/documents/bank-instruction';

/**
 * ============================================================================
 *  BANK MANDATE LETTER — the react-pdf renderer
 *  ---------------------------------------------------------------------------
 *  The PDF twin of `BankInstructionLetterView`. Both consume the same pure
 *  `BankInstructionDocumentModel` (src/lib/documents/bank-instruction.ts) and
 *  print on the same A4 letterhead frame (`PluckLetterheadPdfPage`), so the
 *  letter in the drawer, the letter at /print and the letter in the bank's
 *  inbox are one document.
 *
 *  When the instruction is not in an executable state the page carries a
 *  diagonal watermark — react-pdf has no CSS rotate, so it is drawn as a set
 *  of rotated <Text> nodes around the page centre.
 * ============================================================================
 */

const S = StyleSheet.create({
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  pill: {
    alignSelf: 'flex-start', backgroundColor: C.forest800, color: '#FFFFFF',
    fontFamily: PDF_FONT_SANS, fontSize: 6.2, fontWeight: 700, letterSpacing: 0.9,
    paddingVertical: 3, paddingHorizontal: 7, borderRadius: 10,
  },
  status: {
    fontFamily: PDF_FONT_SANS, fontSize: 6.4, fontWeight: 700, letterSpacing: 0.4,
    color: C.forest800, borderWidth: 0.6, borderColor: C.forest800, borderRadius: 8,
    paddingVertical: 2.5, paddingHorizontal: 7,
  },
  ref: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 10.5, fontWeight: 700, color: C.canopy950, marginTop: 6 },
  date: { fontFamily: PDF_FONT_SANS, fontSize: 7.2, color: '#5F6B57', marginTop: 2 },
  addr: { marginTop: 20 },
  addrHead: { fontFamily: PDF_FONT_SANS, fontSize: 6.2, fontWeight: 700, letterSpacing: 1.1, color: '#5F6B57', textTransform: 'uppercase' },
  addrName: { fontFamily: PDF_FONT_SANS, fontSize: 8.6, fontWeight: 700, color: C.canopy950, marginTop: 3, textTransform: 'uppercase' },
  addrLine: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 7.2, color: '#1F2937', marginTop: 1.5 },
  subject: { fontFamily: PDF_FONT_SANS, fontSize: 9.2, fontWeight: 700, letterSpacing: 0.2, color: '#111827', marginTop: 18, marginBottom: 8 },
  para: { fontFamily: PDF_FONT_SANS, fontSize: 8.2, lineHeight: 1.5, color: '#1F2937', marginBottom: 7 },
  table: { marginTop: 10, marginBottom: 8, borderWidth: 0.5, borderColor: '#DDE3DA' },
  row: { flexDirection: 'row', borderBottomWidth: 0.4, borderBottomColor: '#DDE3DA' },
  rowLast: { flexDirection: 'row' },
  labelCell: { width: '38%', backgroundColor: C.watermark, paddingVertical: 5, paddingHorizontal: 7, fontFamily: PDF_FONT_SANS, fontSize: 6.8, fontWeight: 700, letterSpacing: 0.5, color: C.forest800, textTransform: 'uppercase' },
  valueCell: { width: '62%', paddingVertical: 5, paddingHorizontal: 7, fontFamily: PDF_FONT_SANS, fontSize: 7.8, color: '#111827' },
  valueCellNum: { width: '62%', paddingVertical: 5, paddingHorizontal: 7, fontFamily: PDF_FONT_MONO_STACK, fontSize: 7.8, color: '#111827' },
  figures: { flexDirection: 'row', gap: 10, borderWidth: 1, borderColor: C.forest800, backgroundColor: C.surfaceSubtle, padding: 8, marginBottom: 7 },
  figLabel: { fontFamily: PDF_FONT_SANS, fontSize: 6, fontWeight: 700, letterSpacing: 0.8, color: C.forest800, textTransform: 'uppercase' },
  figValue: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 12, fontWeight: 700, color: C.canopy950, marginTop: 2 },
  wordsValue: { fontFamily: PDF_FONT_SANS, fontSize: 7.6, fontWeight: 600, letterSpacing: 0.2, color: C.canopy950, marginTop: 2 },
  fx: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 7.2, color: '#5F6B57', marginBottom: 7 },
  signGrid: { flexDirection: 'row', gap: 20, marginTop: 20 },
  signCol: { flexGrow: 1, flexBasis: 0 },
  signRule: { borderTopWidth: 1, borderTopColor: C.canopy950, marginTop: 28 },
  signRole: { fontFamily: PDF_FONT_SANS, fontSize: 7, fontWeight: 700, color: C.canopy950, marginTop: 5 },
  signName: { fontFamily: PDF_FONT_SANS, fontSize: 7, color: '#1F2937', marginTop: 2 },
  signCap: { fontFamily: PDF_FONT_SANS, fontSize: 6.4, color: '#5F6B57', marginTop: 1 },
  stamp: { marginTop: 16, borderWidth: 1, borderStyle: 'dashed', borderColor: C.emerald600, borderRadius: 4, paddingVertical: 6, paddingHorizontal: 9 },
  stampText: { fontFamily: PDF_FONT_SANS, fontSize: 6.8, fontWeight: 700, letterSpacing: 0.6, color: C.emerald600, textTransform: 'uppercase' },
  prov: { fontFamily: PDF_FONT_SANS, fontSize: 5.6, color: '#8B948B', marginTop: 10 },
});

/** Full-page diagonal watermark drawn as repeated rotated text nodes. */
function Diagonal({ text }: { text: string }) {
  const rows = [-180, -90, 0, 90, 180];
  return (
    <View fixed style={{ position: 'absolute', top: 0, left: 0, width: A4.width, height: A4.height, alignItems: 'center', justifyContent: 'center' }} wrap={false}>
      {rows.map((dy) => (
        <Text
          key={dy}
          style={{
            position: 'absolute',
            top: A4.height / 2 + dy,
            left: -120,
            width: A4.width + 240,
            textAlign: 'center',
            transform: 'rotate(-28deg)',
            fontFamily: PDF_FONT_SANS,
            fontSize: 38,
            fontWeight: 700,
            letterSpacing: 2,
            color: 'rgba(17,28,9,0.06)',
          }}
        >
          {text}
        </Text>
      ))}
    </View>
  );
}

export default function BankMandateLetterPdf({ model }: { model: BankInstructionDocumentModel }) {
  return (
    <Document title={`${model.docType} · ${model.reference}`} author="Pluck Agro Allied Limited" subject={model.subject}>
      <PluckLetterheadPdfPage docType={model.docType} reference={model.reference} date={model.date}>
        {model.watermark ? <Diagonal text={model.watermark} /> : null}

        <View style={S.topRow}>
          <View>
            <Text style={S.pill}>OFFICIAL BANK MANDATE</Text>
            <Text style={S.ref}>{model.reference}</Text>
            <Text style={S.date}>Date: {model.date}</Text>
          </View>
          <Text style={S.status}>{model.status.replaceAll('_', ' ')}</Text>
        </View>

        <View style={S.addr}>
          <Text style={S.addrHead}>{model.addresseeHeading}</Text>
          {model.addresseeLines.length > 0 ? (
            <>
              <Text style={S.addrName}>{model.addresseeLines[0]}</Text>
              {model.addresseeLines.slice(1).map((line, i) => (
                <Text key={i} style={S.addrLine}>{line}</Text>
              ))}
            </>
          ) : (
            <Text style={S.addrLine}>Our bankers — corporate branch</Text>
          )}
        </View>

        <Text style={S.subject}>{model.subject}</Text>
        <Text style={S.para}>{model.salutation}</Text>
        <Text style={S.para}>{model.opening}</Text>

        <View style={S.table} wrap={false}>
          {model.coordinates.map((row, i) => (
            <View key={row.label} style={i === model.coordinates.length - 1 ? S.rowLast : S.row}>
              <Text style={S.labelCell}>{row.label}</Text>
              <Text style={/amount|account|rate|debit/i.test(row.label) ? S.valueCellNum : S.valueCell}>{row.value}</Text>
            </View>
          ))}
        </View>

        <View style={S.figures} wrap={false}>
          <View style={{ flexGrow: 1, flexBasis: 0 }}>
            <Text style={S.figLabel}>Amount in figures</Text>
            <Text style={S.figValue}>{model.figures}</Text>
          </View>
          <View style={{ flexGrow: 1.6, flexBasis: 0 }}>
            <Text style={S.figLabel}>Amount in words</Text>
            <Text style={S.wordsValue}>{model.words}</Text>
          </View>
        </View>
        {model.fxLine ? <Text style={S.fx}>{model.fxLine}</Text> : null}

        <Text style={S.para}>{model.closing}</Text>

        <View style={S.signGrid} wrap={false}>
          {model.signatories.map((sig) => (
            <View key={sig.role} style={S.signCol}>
              <View style={S.signRule} />
              <Text style={S.signRole}>{sig.role}</Text>
              <Text style={S.signName}>Name: {sig.name}</Text>
              <Text style={S.signCap}>{sig.caption}</Text>
            </View>
          ))}
        </View>

        {model.stamp ? (
          <View style={S.stamp} wrap={false}>
            <Text style={S.stampText}>{model.stamp}</Text>
          </View>
        ) : null}
        <Text style={S.prov}>{model.provenance}</Text>
      </PluckLetterheadPdfPage>
    </Document>
  );
}
