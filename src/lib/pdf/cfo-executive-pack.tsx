import { Document, Text, View } from '@react-pdf/renderer';

import { LEGAL_ENTITY_NAME } from '@/lib/brand';
import { PDF_FONT_MONO_STACK, PDF_FONT_SANS } from '@/lib/pdf/fonts';
import PluckLetterheadPdfPage, { pluckPdfTable as pdfTable, pluckPdfType as pdfType } from '@/lib/pdf/PluckLetterheadPdfPage';
import type {
  CfoControlCenterAnalytics,
  ExecutiveCommandAnalytics,
} from '@/services/analytics/types';

/**
 * The two analytical dashboards, printed as one Board pack on Pluck Agro
 * stationery. The pack receives the SAME payloads the pages render, so the
 * PDF and the screen cannot disagree.
 *
 * Section order mirrors the on-screen zones:
 *   1 · Board-resolved KPI scorecard
 *   2 · Enterprise value attribution
 *   3 · Comparative income statement
 *   4 · Cash flow, liquidity and working capital
 *   5 · Mass balance and inventory audit
 *   6 · Control tie-out and exceptions
 *   plus, for the executive pack: GP bridge, container economics, poultry
 *   matrix and the baseline of the stress-test simulator.
 */

const C = { ink: '#14200d', muted: '#5f6b57', line: '#dde3da', green: '#0c8838', red: '#be123c', orange: '#c68a12', navy: '#111c09', soft: '#f5f7f4' } as const;

const ngn = (v: string | null) => {
  if (v === null) return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${n < 0 ? '-' : ''}NGN ${Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const pct = (v: string | null) => (v === null ? '—' : `${v}%`);

export interface CfoExecutivePackModel {
  kind: 'cfo' | 'executive';
  scopeLabel: string;
  periodLabel: string;
  periodRange: string;
  reportingDate: string;
  issuedAt: string;
  reference: string;
  cfo: CfoControlCenterAnalytics;
  executive?: ExecutiveCommandAnalytics;
}

function Section({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <View style={{ marginTop: 10, marginBottom: 4, borderBottomWidth: 0.6, borderBottomColor: C.line, paddingBottom: 2 }} wrap={false}>
      <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 9, fontWeight: 700, color: C.navy, letterSpacing: 0.3 }}>{title}</Text>
      {subtitle ? <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 6.8, color: C.muted, marginTop: 1 }}>{subtitle}</Text> : null}
    </View>
  );
}

function Row({ label, value, strong = false, tone }: { label: string; value: string; strong?: boolean; tone?: 'green' | 'red' | 'orange' }) {
  const color = tone === 'green' ? C.green : tone === 'red' ? C.red : tone === 'orange' ? C.orange : C.ink;
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 1.6, borderBottomWidth: 0.3, borderBottomColor: '#eef1ec' }}>
      <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 7.2, color: C.muted }}>{label}</Text>
      <Text style={{ fontFamily: PDF_FONT_MONO_STACK, fontSize: 7.2, color, fontWeight: strong ? 700 : 400 }}>{value}</Text>
    </View>
  );
}

function KpiTable({ kpis }: { kpis: CfoControlCenterAnalytics['kpis'] }) {
  const cols = [
    { key: 'label', header: 'Board KPI', flex: 3, num: false },
    { key: 'value', header: 'Actual', flex: 1.3, num: true },
    { key: 'target', header: 'Target', flex: 1.2, num: true },
    { key: 'status', header: 'Status', flex: 1, num: false },
    { key: 'res', header: 'Resolution', flex: 1.6, num: false },
  ];
  return (
    <View>
      <View style={pdfTable.headRow} fixed>
        {cols.map((c) => (
          <Text key={c.key} style={[pdfTable.headCell, { flexGrow: c.flex, flexBasis: 0, textAlign: c.num ? 'right' : 'left' }]}>{c.header}</Text>
        ))}
      </View>
      {kpis.map((k, i) => (
        <View key={k.metricKey} style={i % 2 === 0 ? pdfTable.bodyRow : pdfTable.bodyRowAlt}>
          <Text style={[pdfTable.bodyCell, { flexGrow: 3, flexBasis: 0 }]}>{k.label}</Text>
          <Text style={[pdfTable.bodyCellNum, { flexGrow: 1.3, flexBasis: 0 }]}>{k.value}</Text>
          <Text style={[pdfTable.bodyCellNum, { flexGrow: 1.2, flexBasis: 0 }]}>{k.target.targetValue ?? '—'}</Text>
          <Text style={[pdfTable.bodyCell, { flexGrow: 1, flexBasis: 0, color: k.target.status === 'ON_TARGET' ? C.green : k.target.status === 'BREACH' ? C.red : k.target.status === 'WATCH' ? C.orange : C.muted, fontWeight: 700 }]}>{k.target.status.replace('_', ' ')}</Text>
          <Text style={[pdfTable.bodyCell, { flexGrow: 1.6, flexBasis: 0, color: C.muted }]}>{k.target.boardResolutionRef ?? '—'}</Text>
        </View>
      ))}
    </View>
  );
}

export default function CfoExecutivePackPdf({ model }: { model: CfoExecutivePackModel }) {
  const c = model.cfo;
  const e = model.executive;
  const docType = model.kind === 'cfo' ? 'CFO CONTROL CENTER PACK' : 'EXECUTIVE COMMAND PACK';
  return (
    <Document
      title={`${LEGAL_ENTITY_NAME} — ${docType}`}
      author={LEGAL_ENTITY_NAME}
      subject={docType}
      creator={LEGAL_ENTITY_NAME}
    >
      <PluckLetterheadPdfPage docType={docType} reference={model.reference} date={model.issuedAt}>
        <Text style={[pdfType.paragraph, { marginBottom: 6 }]}>
          {model.scopeLabel} · {model.periodLabel} ({model.periodRange}) · reporting date {model.reportingDate}. Every figure is read from the posted ledger through the Phase 2 engines and scored against the Board-resolved KPI thresholds. No figure is a forecast.
        </Text>

        <View style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }} wrap={false}>
          {[
            { label: 'On target', value: String(c.boardCounts.onTarget), color: C.green },
            { label: 'Watch', value: String(c.boardCounts.watch), color: C.orange },
            { label: 'Breach', value: String(c.boardCounts.breach), color: C.red },
            { label: 'No data', value: String(c.boardCounts.noData), color: C.muted },
            { label: 'Metrics scored', value: String(c.boardCounts.total), color: C.ink },
          ].map((m) => (
            <View key={m.label} style={{ flexGrow: 1, flexBasis: 0, borderWidth: 0.5, borderColor: C.line, borderRadius: 3, padding: 5, backgroundColor: C.soft }}>
              <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 6.2, color: C.muted, letterSpacing: 0.3 }}>{m.label.toUpperCase()}</Text>
              <Text style={{ fontFamily: PDF_FONT_MONO_STACK, fontSize: 12, fontWeight: 700, color: m.color, marginTop: 1 }}>{m.value}</Text>
            </View>
          ))}
        </View>

        <Section title="1 · Board-resolved KPI scorecard" subtitle="Actual against the Board target, warning and critical thresholds" />
        <KpiTable kpis={c.kpis} />

        <Section title="2 · Enterprise value attribution" subtitle="Asset-backed identity — no multiple" />
        <Row label="Opening enterprise value" value={ngn(c.ev.openingEvNgn)} />
        {c.ev.steps.filter((s) => s.kind === 'BRIDGE').map((s) => (
          <Row key={s.key} label={`  ${s.favorable ? '+' : '-'} ${s.label}`} value={ngn(s.amountNgn)} tone={s.favorable ? 'green' : 'red'} />
        ))}
        <Row label="Closing enterprise value" value={ngn(c.ev.closingEvNgn)} strong />
        <Row label="Bridge residual" value={ngn(c.ev.residualNgn)} tone={c.ev.ties ? 'green' : 'orange'} />

        <Section title="3 · Comparative common-size income statement" subtitle={`Current period against ${c.statement.prior.label} and ${c.statement.priorYear.label}`} />
        <View style={pdfTable.headRow} fixed>
          <Text style={[pdfTable.headCell, { flexGrow: 2.4, flexBasis: 0 }]}>Line</Text>
          {c.statement.columns.map((col) => (
            <Text key={col.key} style={[pdfTable.headCell, { flexGrow: 1.5, flexBasis: 0, textAlign: 'right' }]}>{col.label}</Text>
          ))}
        </View>
        {c.statement.rows.map((r, i) => (
          <View key={r.key} style={i % 2 === 0 ? pdfTable.bodyRow : pdfTable.bodyRowAlt}>
            <Text style={[pdfTable.bodyCell, { flexGrow: 2.4, flexBasis: 0, fontWeight: r.emphasise ? 700 : 400 }]}>{r.label}</Text>
            {r.amounts.map((a, ci) => (
              <Text key={ci} style={[pdfTable.bodyCellNum, { flexGrow: 1.5, flexBasis: 0, fontWeight: r.emphasise ? 700 : 400 }]}>{ngn(a)}</Text>
            ))}
          </View>
        ))}

        <Section title="4 · Cash flow, liquidity and working capital" subtitle="IAS 7 indirect method; ratios against the Board thresholds" />
        <Row label="Opening cash" value={ngn(c.cashFlow.openingCashNgn)} />
        <Row label="Net operating cash flow" value={ngn(c.cashFlow.netOperatingNgn)} />
        <Row label="Net investing cash flow" value={ngn(c.cashFlow.netInvestingNgn)} />
        <Row label="Net financing cash flow" value={ngn(c.cashFlow.netFinancingNgn)} />
        <Row label="Closing cash (computed)" value={ngn(c.cashFlow.computedClosingNgn)} strong />
        <Row label="Closing cash (balance sheet)" value={ngn(c.cashFlow.closingCashNgn)} />
        {c.ratioStrip.map((r) => (
          <Row key={r.metricKey} label={`${r.label} (target ${r.target.targetValue ?? '—'})`} value={r.value === null ? '—' : `${r.value} ${r.unitLabel}`} tone={r.target.status === 'ON_TARGET' ? 'green' : r.target.status === 'BREACH' ? 'red' : r.target.status === 'WATCH' ? 'orange' : undefined} />
        ))}

        <Section title="5 · Mass balance and inventory audit" subtitle="Raw → clean → waste roll-forward" />
        <Row label="Raw opening (kg)" value={c.massBalance.milling.rawOpeningKg} />
        <Row label="Raw purchased (kg)" value={c.massBalance.milling.rawPurchasedKg} />
        <Row label="Raw consumed (kg)" value={c.massBalance.milling.rawUsedKg} />
        <Row label="Clean generated (kg)" value={c.massBalance.milling.cleanGeneratedKg} />
        <Row label="Clean dispatched (kg)" value={c.massBalance.milling.cleanDispatchedKg} />
        <Row label="Waste generated (kg)" value={c.massBalance.milling.wasteGeneratedKg} />
        <Row label="Waste sold (kg)" value={c.massBalance.milling.wasteSoldKg} />
        <Row label="Unaccounted (kg)" value={c.massBalance.milling.unaccountedKg} tone={c.massBalance.milling.ties ? 'green' : 'orange'} />
        <Row label="Clean yield" value={pct(c.massBalance.milling.yieldPct)} strong />

        <Section title="6 · Control-account tie-out and exceptions" subtitle={`${c.tieOut.tiedCount} of ${c.tieOut.totalCount} control accounts tie`} />
        {c.tieOut.points.map((p) => (
          <Row key={p.key} label={`${p.label} (GL ${p.glCodes.join(', ')})`} value={ngn(p.varianceNgn)} tone={p.ties ? 'green' : 'red'} />
        ))}
        {c.exceptions.length > 0 ? c.exceptions.map((x, i) => (
          <Row key={`${x.code}-${i}`} label={`${x.code} — ${x.message}`} value={x.severity} tone={x.severity === 'DANGER' ? 'red' : x.severity === 'WARNING' ? 'orange' : undefined} />
        )) : <Row label="No control exception was raised for this period." value="✓" tone="green" />}

        {e ? (
          <>
            <Section title="E · Gross-profit bridge and divisional returns" subtitle={`${e.gpBridge.priorLabel} → current`} />
            <Row label="Prior gross profit" value={ngn(e.gpBridge.priorGrossProfitNgn)} />
            {e.gpBridge.steps.filter((s) => s.kind === 'BRIDGE').map((s) => (
              <Row key={s.key} label={`  ${s.favorable ? '+' : '-'} ${s.label}`} value={ngn(s.amountNgn)} tone={s.favorable ? 'green' : 'red'} />
            ))}
            <Row label="Current gross profit" value={ngn(e.gpBridge.currentGrossProfitNgn)} strong />
            {e.roceByDivision.map((d) => (
              <Row key={d.division} label={`ROCE — ${d.label} (target ${d.target.targetValue ?? '—'})`} value={pct(d.rocePct)} />
            ))}

            <Section title="E · Container unit economics" subtitle={`One ${e.container.mtPerContainer} MT FCL container`} />
            {e.container.lines.map((l) => (
              <Row key={l.key} label={l.label} value={`${l.kind === 'SUBTRACT' ? '-' : ''}${ngn(l.amountNgn)}`} tone={l.kind === 'SUBTRACT' ? 'red' : undefined} />
            ))}
            <Row label="Net profit per container" value={ngn(e.container.netProfitNgn)} strong />
            <Row label="Net profit per container (USD)" value={`USD ${Number(e.container.netProfitUsd).toLocaleString('en-US', { maximumFractionDigits: 0 })}`} strong />
            <Row label="Breakeven FOB" value={`USD ${Number(e.container.breakevenFobUsdPerMt).toLocaleString('en-US', { maximumFractionDigits: 0 })}/MT`} />

            <Section title="E · Poultry site matrix" subtitle="Hen-day, crate margin, FCR, mortality, dressing yield" />
            <View style={pdfTable.headRow} fixed>
              {['Site', 'Live birds', 'Hen-day', 'Crates', 'Margin', 'FCR', 'Mortality', 'Yield'].map((h, i) => (
                <Text key={h} style={[pdfTable.headCell, { flexGrow: i === 0 ? 2 : 1, flexBasis: 0, textAlign: i === 0 ? 'left' : 'right' }]}>{h}</Text>
              ))}
            </View>
            {e.poultry.sites.map((s, i) => (
              <View key={s.siteId} style={i % 2 === 0 ? pdfTable.bodyRow : pdfTable.bodyRowAlt}>
                <Text style={[pdfTable.bodyCell, { flexGrow: 2, flexBasis: 0 }]}>{s.siteCode}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1, flexBasis: 0 }]}>{s.liveBirds.toLocaleString('en-GB')}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1, flexBasis: 0 }]}>{pct(s.henDayPct)}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1, flexBasis: 0 }]}>{s.cratesSold.toLocaleString('en-GB')}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1, flexBasis: 0 }]}>{pct(s.crateMarginPct)}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1, flexBasis: 0 }]}>{s.fcr ?? '—'}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1, flexBasis: 0 }]}>{pct(s.mortalityPct)}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1, flexBasis: 0 }]}>{pct(s.dressingYieldPct)}</Text>
              </View>
            ))}

            <Section title="E · Stress-test baseline" subtitle="The six inputs the simulator starts from — see the Executive dashboard for live scenarios" />
            <Row label="USD / NGN FX" value={`NGN ${e.simulatorInputs.fxNgnPerUsd}`} />
            <Row label="FOB price" value={`USD ${e.simulatorInputs.fobUsdPerMt}/MT`} />
            <Row label="Raw gum price" value={`NGN ${e.simulatorInputs.rawGumNgnPerKg}/KG`} />
            <Row label="Clean yield" value={pct(e.simulatorInputs.cleanYieldPct)} />
            <Row label="Feed cost delta" value={pct(e.simulatorInputs.feedCostDeltaPct)} />
            <Row label="Layer hen-day" value={pct(e.simulatorInputs.layerHenDayPct)} />
            <Row label="Baseline container net profit" value={ngn(e.simulatorInputs.baseline.containerNetProfitNgn)} strong />
            <Row label="Baseline cash runway" value={e.simulatorInputs.baseline.cashRunwayMonths === null ? '—' : `${e.simulatorInputs.baseline.cashRunwayMonths} months`} strong />
          </>
        ) : null}

        <View style={{ marginTop: 12, borderTopWidth: 0.6, borderTopColor: C.line, paddingTop: 4 }}>
          <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 6.4, color: C.muted, lineHeight: 1.5 }}>
            Internal management instrument · {LEGAL_ENTITY_NAME} · generated {model.issuedAt} · every figure is read from the posted ledger through the Phase 2 engines and scored against the Board-resolved KPI thresholds · the simulator is a projection, not a forecast · this pack is not a certified financial statement.
          </Text>
        </View>
      </PluckLetterheadPdfPage>
    </Document>
  );
}
