import { Document, Text, View, StyleSheet } from '@react-pdf/renderer';

import { A4, BRAND_COLORS as C, LEGAL_ENTITY_NAME, LETTERHEAD_METRICS } from '@/lib/brand';
import PluckLetterheadPage, { pdfTable, pdfType } from '@/lib/pdf/PluckLetterheadPage';
import { PDF_FONT_MONO_STACK, PDF_FONT_SANS } from '@/lib/pdf/fonts';
import { moneyNGN } from '@/lib/money';
import { dailyReportNarrative, type DailyReportPayload, type FarmDailyReportRecord } from '@/lib/farm-daily-report';

const PAGE_CONTENT_WIDTH = A4.width - LETTERHEAD_METRICS.paddingLeft - LETTERHEAD_METRICS.paddingRight;

const S = StyleSheet.create({
  narrative: { fontFamily: PDF_FONT_SANS, fontSize: 8, lineHeight: 1.45, color: '#14200D', marginBottom: 4 },
  section: { marginTop: 10, marginBottom: 2 },
  sectionTitle: { fontFamily: PDF_FONT_SANS, fontSize: 7.2, fontWeight: 700, letterSpacing: 0.7, color: C.forest800, marginBottom: 4, textTransform: 'uppercase' },
  statGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginBottom: 4 },
  statCell: { width: (PAGE_CONTENT_WIDTH - 12) / 4, borderWidth: 0.4, borderColor: '#DDE3DA', padding: 4, marginBottom: 2 },
  statLabel: { fontFamily: PDF_FONT_SANS, fontSize: 5.8, fontWeight: 600, letterSpacing: 0.3, color: '#5F6B57', textTransform: 'uppercase' },
  statValue: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 8.6, fontWeight: 700, color: '#14200D', marginTop: 1.5 },
  kvRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2.5, borderBottomWidth: 0.3, borderBottomColor: '#E5E9E3' },
  kvLabel: { fontFamily: PDF_FONT_SANS, fontSize: 7.4, color: '#5F6B57' },
  kvValue: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 7.6, color: '#14200D' },
  kvValueStrong: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 7.6, fontWeight: 700, color: '#14200D' },
  alertRow: { flexDirection: 'row', gap: 5, paddingVertical: 2.5, borderBottomWidth: 0.3, borderBottomColor: '#E5E9E3' },
  alertBadge: { fontFamily: PDF_FONT_SANS, fontSize: 5.8, fontWeight: 700, letterSpacing: 0.4, paddingHorizontal: 3, paddingVertical: 1.2, borderRadius: 2 },
  alertText: { fontFamily: PDF_FONT_SANS, fontSize: 7.2, color: '#14200D', flex: 1, lineHeight: 1.35 },
  note: { fontFamily: PDF_FONT_SANS, fontSize: 6.4, color: '#5F6B57', marginTop: 3, lineHeight: 1.35 },
  source: { fontFamily: PDF_FONT_MONO_STACK, fontSize: 5.8, color: '#8B948B', lineHeight: 1.4 },
});

const money = (v: string) => moneyNGN(v, { code: false });

const ALERT_COLOR: Record<string, { bg: string; fg: string }> = {
  CRITICAL: { bg: '#FEE2E2', fg: '#991B1B' },
  WARNING: { bg: '#FEF3C7', fg: '#78350F' },
  INFO: { bg: '#EFF3ED', fg: '#2C4418' },
};

/** One frozen farm daily report, printed on Pluck Agro stationery. */
export default function FarmDailyReportPdf({ report }: { report: FarmDailyReportRecord }) {
  const p: DailyReportPayload = report.payload;
  const h = p.headline;
  const narrative = dailyReportNarrative(report);
  const dateLabel = new Date(`${report.reportDate}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'long', day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC',
  });

  const stats: Array<{ label: string; value: string }> = [
    { label: 'Closing population', value: h.closingBirds.toLocaleString() },
    { label: 'Intake today', value: h.intakeHeads.toLocaleString() },
    { label: 'Mortality', value: h.mortality.toLocaleString() },
    { label: 'Culled', value: h.culled.toLocaleString() },
    { label: 'Eggs collected', value: p.eggs.collected.toLocaleString() },
    { label: 'Good salable', value: p.eggs.goodSalable.toLocaleString() },
    { label: 'Gate sales', value: money(p.cash.gateSalesNgn) },
    { label: 'Farm valuation', value: money(p.valuation.farmValuationNgn) },
  ];

  return (
    <Document
      title={`${LEGAL_ENTITY_NAME} — Farm Daily Report ${report.reportDate}`}
      author={LEGAL_ENTITY_NAME}
      subject="Farm daily report"
      creator={LEGAL_ENTITY_NAME}
    >
      <PluckLetterheadPage
        docType="FARM DAILY REPORT"
        reference={report.reportRef}
        date={dateLabel}
      >
        {/* Site + version line */}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
          <Text style={[S.narrative, { fontWeight: 700 }]}>{report.siteLabel} · {dateLabel}</Text>
          <Text style={S.narrative}>Version {report.version} · {report.status === 'SUPERSEDED' ? 'Superseded' : 'Current'}{report.preparedByName ? ` · Prepared by ${report.preparedByName}` : ''}</Text>
        </View>

        {/* Narrative */}
        <View style={S.section}>
          <Text style={S.sectionTitle}>Executive summary</Text>
          {narrative.map((line, i) => (
            <Text key={i} style={S.narrative}>{line}</Text>
          ))}
        </View>

        {/* Headline stats */}
        <View style={S.section}>
          <Text style={S.sectionTitle}>The day at a glance</Text>
          <View style={S.statGrid}>
            {stats.map((s) => (
              <View key={s.label} style={S.statCell}>
                <Text style={S.statLabel}>{s.label}</Text>
                <Text style={S.statValue}>{s.value}</Text>
              </View>
            ))}
          </View>
        </View>

        {/* Alerts */}
        <View style={S.section} wrap={false}>
          <Text style={S.sectionTitle}>Alerts ({p.alerts.length})</Text>
          {p.alerts.length === 0 ? (
            <Text style={S.note}>No alerts — mortality within cap, every collection recorded, no unapproved sale.</Text>
          ) : (
            p.alerts.map((a, i) => {
              const c = ALERT_COLOR[a.level] ?? ALERT_COLOR.INFO!;
              return (
                <View key={i} style={S.alertRow}>
                  <Text style={[S.alertBadge, { backgroundColor: c.bg, color: c.fg }]}>{a.level}</Text>
                  <Text style={S.alertText}>{a.message}</Text>
                </View>
              );
            })
          )}
        </View>

        {/* Flock-by-flock table */}
        <View style={S.section}>
          <Text style={S.sectionTitle}>Flock-by-flock record</Text>
          {p.flocks.length === 0 ? (
            <Text style={S.note}>No flock had a pen log, egg collection or intake on this day.</Text>
          ) : (
            <View>
              <View style={pdfTable.headRow} fixed>
                {['Batch', 'House', 'Type', 'Opening', 'Intake', 'Mortality', 'Closing', 'Mort. %', 'Feed kg', 'Eggs', 'Hen-day %'].map((header, i) => (
                  <Text key={header} style={[pdfTable.headCell, { flex: i === 0 ? 1.6 : i === 1 ? 2.2 : 1, textAlign: i >= 3 ? 'right' : 'left' }]}>
                    {header}
                  </Text>
                ))}
              </View>
              {p.flocks.map((f, ri) => (
                <View key={f.batchRef} style={ri % 2 === 0 ? pdfTable.bodyRow : pdfTable.bodyRowAlt} wrap={false}>
                  <Text style={[pdfTable.bodyCell, { flex: 1.6 }]}>{f.batchRef}</Text>
                  <Text style={[pdfTable.bodyCell, { flex: 2.2 }]}>{f.house}</Text>
                  <Text style={[pdfTable.bodyCell, { flex: 1 }]}>{f.flockType}</Text>
                  <Text style={[pdfTable.bodyCellNum, { flex: 1 }]}>{f.openingBirds.toLocaleString()}</Text>
                  <Text style={[pdfTable.bodyCellNum, { flex: 1 }]}>{f.intakeToday > 0 ? f.intakeToday.toLocaleString() : '—'}</Text>
                  <Text style={[pdfTable.bodyCellNum, { flex: 1 }]}>{f.mortality.toLocaleString()}</Text>
                  <Text style={[pdfTable.bodyCellNum, { flex: 1 }]}>{f.closingBirds.toLocaleString()}</Text>
                  <Text style={[pdfTable.bodyCellNum, { flex: 1 }]}>{f.mortalityPct}%</Text>
                  <Text style={[pdfTable.bodyCellNum, { flex: 1 }]}>{Number(f.feedKg).toLocaleString('en-GB', { maximumFractionDigits: 1 })}</Text>
                  <Text style={[pdfTable.bodyCellNum, { flex: 1 }]}>{f.eggsCollected > 0 ? f.eggsCollected.toLocaleString() : '—'}</Text>
                  <Text style={[pdfTable.bodyCellNum, { flex: 1 }]}>{f.eggsCollected > 0 ? `${f.henDayPct}%` : '—'}</Text>
                </View>
              ))}
            </View>
          )}
        </View>

        {/* Feed / cash / valuation */}
        <View style={{ marginTop: 10, flexDirection: 'row', gap: 12 }}>
          <View style={{ flex: 1 }}>
            <Text style={S.sectionTitle}>Eggs</Text>
            <View style={S.kvRow}><Text style={S.kvLabel}>Collected</Text><Text style={S.kvValue}>{p.eggs.collected.toLocaleString()} ({p.eggs.crateDisplay})</Text></View>
            <View style={S.kvRow}><Text style={S.kvLabel}>Good salable</Text><Text style={S.kvValue}>{p.eggs.goodSalable.toLocaleString()}</Text></View>
            <View style={S.kvRow}><Text style={S.kvLabel}>Cracked / broken</Text><Text style={S.kvValue}>{p.eggs.cracked.toLocaleString()} / {p.eggs.broken.toLocaleString()}</Text></View>
            <View style={S.kvRow}><Text style={S.kvLabel}>Average hen-day</Text><Text style={S.kvValue}>{p.eggs.avgHenDayPct}%</Text></View>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={S.sectionTitle}>Feed &amp; cash</Text>
            <View style={S.kvRow}><Text style={S.kvLabel}>Feed consumed</Text><Text style={S.kvValue}>{Number(p.feedVet.feedConsumedKg).toLocaleString('en-GB', { maximumFractionDigits: 1 })} kg</Text></View>
            <View style={S.kvRow}><Text style={S.kvLabel}>Medication cost</Text><Text style={S.kvValue}>{money(p.feedVet.medicationCostNgn)}</Text></View>
            <View style={S.kvRow}><Text style={S.kvLabel}>Gate sales recognised</Text><Text style={S.kvValue}>{money(p.cash.gateSalesNgn)}</Text></View>
            <View style={S.kvRow}><Text style={S.kvLabel}>Farm expenses</Text><Text style={S.kvValue}>{money(p.cash.farmExpensesNgn)}</Text></View>
          </View>
        </View>

        <View style={{ marginTop: 10 }} wrap={false}>
          <Text style={S.sectionTitle}>Closing carrying value (IAS 41 / IAS 2)</Text>
          <View style={S.kvRow}><Text style={S.kvLabel}>Biological assets — flocks at carrying value</Text><Text style={S.kvValue}>{money(p.valuation.biologicalAssetsNgn)}</Text></View>
          <View style={S.kvRow}><Text style={S.kvLabel}>Egg room stock at moving-average cost</Text><Text style={S.kvValue}>{money(p.valuation.eggRoomStockNgn)}</Text></View>
          <View style={S.kvRow}><Text style={S.kvLabel}>Feed &amp; vet store at moving-average cost</Text><Text style={S.kvValue}>{money(p.valuation.feedVetStoreNgn)}</Text></View>
          <View style={S.kvRow}><Text style={S.kvLabel}>Farm valuation — total</Text><Text style={S.kvValueStrong}>{money(p.valuation.farmValuationNgn)}</Text></View>
        </View>

        {/* Signatures */}
        <View style={{ marginTop: 24, flexDirection: 'row', gap: 18 }} wrap={false}>
          {['Prepared by — Farm Manager', 'Reviewed by — CFO / Director'].map((label) => (
            <View key={label} style={{ flex: 1 }}>
              <View style={{ borderTopWidth: 0.75, borderTopColor: C.forest800, paddingTop: 3 }}>
                <Text style={[S.statLabel, { fontSize: 6.2 }]}>{label}</Text>
              </View>
              <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 6.6, color: '#8B948B', marginTop: 10 }}>Signature / Date</Text>
            </View>
          ))}
        </View>

        <Text style={[S.note, { marginTop: 12 }]}>
          Prepared from the live ledger and frozen at generation. {report.status === 'SUPERSEDED' ? `This report has been superseded by a later version; it is retained as issued on ${report.reportDate}.` : 'A later correction to a pen log does not change this document; re-generating the day creates a new version.'}
        </Text>
        <View style={{ marginTop: 6 }}>
          <Text style={S.sectionTitle}>Sources</Text>
          {p.sources.map((s) => (
            <Text key={s} style={S.source}>{s}</Text>
          ))}
        </View>
      </PluckLetterheadPage>
    </Document>
  );
}
