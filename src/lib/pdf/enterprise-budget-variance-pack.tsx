import { Document, Text, View } from '@react-pdf/renderer';

import { LEGAL_ENTITY_NAME } from '@/lib/brand';
import { PDF_FONT_MONO_STACK, PDF_FONT_SANS } from '@/lib/pdf/fonts';
import PluckLetterheadPdfPage, { pluckPdfTable as pdfTable, pluckPdfType as pdfType } from '@/lib/pdf/PluckLetterheadPdfPage';

/**
 * The Enterprise Budget & Variance Pack — the periodic board pack for one
 * budget header.
 *
 * Section order:
 *   1 · Budget particulars (reference, version, planning assumptions, enforcement)
 *   2 · Totals (budget, actual, encumbrance, available, utilisation)
 *   3 · Line-by-line variance with encumbrances
 *   4 · Flex split (volume vs spending) where volume data exists
 *   5 · Virements (pending and approved)
 *   6 · Pre-spend guard overrides logged
 *
 * Every number comes from the budget engine; the pack is a rendering.
 */

const C = { ink: '#14200d', muted: '#5f6b57', line: '#dde3da', green: '#0c8838', red: '#be123c', orange: '#c68a12', navy: '#111c09', soft: '#f5f7f4' } as const;

export interface BudgetVariancePackLine {
  glAccountCode: string;
  glAccountName: string;
  division: string;
  budgetNgn: string;
  actualNgn: string;
  encumbranceNgn: string;
  availableNgn: string;
  utilizationPct: string | null;
  varianceNgn: string;
  status: string;
  flexVolumeVarianceNgn: string | null;
  flexSpendingVarianceNgn: string | null;
}

export interface BudgetVariancePackVirement {
  virementRef: string;
  fromLabel: string;
  toLabel: string;
  amountNgn: string;
  status: string;
  reason: string;
}

export interface BudgetVariancePackOverride {
  glAccountCode: string;
  guardStatus: string;
  enforcementMode: string;
  requestedAmountNgn: string;
  availableBudgetNgn: string;
  overrideGranted: boolean;
  reason: string | null;
  createdAt: string;
}

export interface EnterpriseBudgetVariancePackModel {
  budgetCode: string;
  name: string;
  fiscalYear: number;
  divisionScope: string | null;
  status: string;
  versionType: string;
  planningFxRateUsdNgn: string;
  inflationEscalationPct: string;
  enforcementMode: string;
  watchUtilizationPct: string;
  issuedAt: string;
  reference: string;
  totals: {
    budgetNgn: string;
    actualNgn: string;
    encumbranceNgn: string;
    availableNgn: string;
    varianceNgn: string;
    utilizationPct: string | null;
  };
  overBudgetLines: number;
  lines: BudgetVariancePackLine[];
  virements: BudgetVariancePackVirement[];
  overrides: BudgetVariancePackOverride[];
}

const ngn = (v: string | null) => {
  if (v === null) return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${n < 0 ? '-' : ''}NGN ${Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const pct = (v: string | null) => (v === null ? '—' : `${v}%`);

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

export default function EnterpriseBudgetVariancePackPdf({ model }: { model: EnterpriseBudgetVariancePackModel }) {
  const docType = 'ENTERPRISE BUDGET & VARIANCE PACK';
  return (
    <Document title={`${LEGAL_ENTITY_NAME} — ${docType} ${model.budgetCode}`} author={LEGAL_ENTITY_NAME} subject={docType} creator={LEGAL_ENTITY_NAME}>
      <PluckLetterheadPdfPage docType={docType} reference={model.reference} date={model.issuedAt}>
        <Text style={[pdfType.paragraph, { marginBottom: 6 }]}>
          {model.name} · {model.budgetCode} · FY{model.fiscalYear}
          {model.divisionScope ? ` · ${model.divisionScope.replaceAll('_', ' ')}` : ' · group-wide'} · {model.status.replaceAll('_', ' ')} · {model.versionType}. Planning FX {model.planningFxRateUsdNgn} NGN/USD · inflation {model.inflationEscalationPct}% · enforcement {model.enforcementMode.replaceAll('_', ' ')} · watch threshold {model.watchUtilizationPct}%.
        </Text>

        {/* Totals strip */}
        <View style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }} wrap={false}>
          {[
            { label: 'Budget', value: ngn(model.totals.budgetNgn), color: C.ink },
            { label: 'Actual', value: ngn(model.totals.actualNgn), color: C.ink },
            { label: 'Encumbered', value: ngn(model.totals.encumbranceNgn), color: C.orange },
            { label: 'Available', value: ngn(model.totals.availableNgn), color: Number(model.totals.availableNgn) < 0 ? C.red : C.green },
            { label: 'Utilisation', value: pct(model.totals.utilizationPct), color: model.overBudgetLines > 0 ? C.red : C.green },
          ].map((m) => (
            <View key={m.label} style={{ flexGrow: 1, flexBasis: 0, borderWidth: 0.5, borderColor: C.line, borderRadius: 3, padding: 5, backgroundColor: C.soft }}>
              <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 6.2, color: C.muted, letterSpacing: 0.3 }}>{m.label.toUpperCase()}</Text>
              <Text style={{ fontFamily: PDF_FONT_MONO_STACK, fontSize: 8.5, fontWeight: 700, color: m.color, marginTop: 1 }}>{m.value}</Text>
            </View>
          ))}
        </View>

        <Section title="1 · Budget particulars" />
        <Row label="Budget reference" value={model.budgetCode} strong />
        <Row label="Budget name" value={model.name} />
        <Row label="Fiscal year" value={String(model.fiscalYear)} />
        <Row label="Division scope" value={model.divisionScope ? model.divisionScope.replaceAll('_', ' ') : 'Group-wide'} />
        <Row label="Version" value={model.versionType} />
        <Row label="Status" value={model.status.replaceAll('_', ' ')} />
        <Row label="Enforcement mode" value={model.enforcementMode.replaceAll('_', ' ')} />
        <Row label="Watch threshold" value={`${model.watchUtilizationPct}%`} />
        <Row label="Lines over budget" value={String(model.overBudgetLines)} tone={model.overBudgetLines > 0 ? 'red' : 'green'} />
        <Row label="Variance (actual − budget)" value={ngn(model.totals.varianceNgn)} strong tone={Number(model.totals.varianceNgn) > 0 ? 'red' : 'green'} />

        <Section title="2 · Line-by-line variance (with encumbrances)" subtitle="Budget, actual, committed-but-unspent, available, utilisation" />
        <View style={pdfTable.headRow} fixed>
          <Text style={[pdfTable.headCell, { flexGrow: 0.7, flexBasis: 0 }]}>GL</Text>
          <Text style={[pdfTable.headCell, { flexGrow: 2.6, flexBasis: 0 }]}>Account</Text>
          <Text style={[pdfTable.headCell, { flexGrow: 1.1, flexBasis: 0 }]}>Division</Text>
          <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1.2, flexBasis: 0 }]}>Budget</Text>
          <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1.2, flexBasis: 0 }]}>Actual</Text>
          <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1.1, flexBasis: 0 }]}>Encum.</Text>
          <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1.2, flexBasis: 0 }]}>Available</Text>
          <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 0.9, flexBasis: 0 }]}>Util %</Text>
          <Text style={[pdfTable.headCell, { flexGrow: 0.8, flexBasis: 0 }]}>Status</Text>
        </View>
        {model.lines.map((l, i) => (
          <View key={`${l.glAccountCode}-${l.division}`} style={i % 2 === 0 ? pdfTable.bodyRow : pdfTable.bodyRowAlt}>
            <Text style={[pdfTable.bodyCell, { flexGrow: 0.7, flexBasis: 0 }]}>{l.glAccountCode}</Text>
            <Text style={[pdfTable.bodyCell, { flexGrow: 2.6, flexBasis: 0 }]}>{l.glAccountName}</Text>
            <Text style={[pdfTable.bodyCell, { flexGrow: 1.1, flexBasis: 0 }]}>{l.division.replaceAll('_', ' ')}</Text>
            <Text style={[pdfTable.bodyCellNum, { flexGrow: 1.2, flexBasis: 0 }]}>{ngn(l.budgetNgn)}</Text>
            <Text style={[pdfTable.bodyCellNum, { flexGrow: 1.2, flexBasis: 0 }]}>{ngn(l.actualNgn)}</Text>
            <Text style={[pdfTable.bodyCellNum, { flexGrow: 1.1, flexBasis: 0 }]}>{ngn(l.encumbranceNgn)}</Text>
            <Text style={[pdfTable.bodyCellNum, { flexGrow: 1.2, flexBasis: 0, color: Number(l.availableNgn) < 0 ? C.red : C.ink }]}>{ngn(l.availableNgn)}</Text>
            <Text style={[pdfTable.bodyCellNum, { flexGrow: 0.9, flexBasis: 0 }]}>{pct(l.utilizationPct)}</Text>
            <Text style={[pdfTable.bodyCell, { flexGrow: 0.8, flexBasis: 0, fontWeight: 700, color: l.status === 'OVER' ? C.red : l.status === 'UNDER' ? C.green : C.muted }]}>{l.status}</Text>
          </View>
        ))}
        {model.lines.length === 0 && (
          <Text style={[pdfType.paragraph, { color: C.muted }]}>No budget lines exist on this header yet.</Text>
        )}

        {model.lines.some((l) => l.flexVolumeVarianceNgn !== null) && (
          <>
            <Section title="3 · Flex split" subtitle="Volume component vs spending component of the variance" />
            <View style={pdfTable.headRow} fixed>
              <Text style={[pdfTable.headCell, { flexGrow: 2.4, flexBasis: 0 }]}>Account</Text>
              <Text style={[pdfTable.headCell, { flexGrow: 1.2, flexBasis: 0 }]}>Division</Text>
              <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1.4, flexBasis: 0 }]}>Volume</Text>
              <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1.4, flexBasis: 0 }]}>Spending</Text>
              <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1.4, flexBasis: 0 }]}>Total variance</Text>
            </View>
            {model.lines.filter((l) => l.flexVolumeVarianceNgn !== null).map((l, i) => (
              <View key={`${l.glAccountCode}-${l.division}-flex`} style={i % 2 === 0 ? pdfTable.bodyRow : pdfTable.bodyRowAlt}>
                <Text style={[pdfTable.bodyCell, { flexGrow: 2.4, flexBasis: 0 }]}>{l.glAccountName}</Text>
                <Text style={[pdfTable.bodyCell, { flexGrow: 1.2, flexBasis: 0 }]}>{l.division.replaceAll('_', ' ')}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1.4, flexBasis: 0 }]}>{ngn(l.flexVolumeVarianceNgn)}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1.4, flexBasis: 0 }]}>{ngn(l.flexSpendingVarianceNgn)}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1.4, flexBasis: 0 }]}>{ngn(l.varianceNgn)}</Text>
              </View>
            ))}
          </>
        )}

        {model.virements.length > 0 && (
          <>
            <Section title="4 · Virements" subtitle="Maker-checker budget transfers between lines" />
            <View style={pdfTable.headRow} fixed>
              <Text style={[pdfTable.headCell, { flexGrow: 1.3, flexBasis: 0 }]}>Reference</Text>
              <Text style={[pdfTable.headCell, { flexGrow: 2.2, flexBasis: 0 }]}>From</Text>
              <Text style={[pdfTable.headCell, { flexGrow: 2.2, flexBasis: 0 }]}>To</Text>
              <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1.2, flexBasis: 0 }]}>Amount</Text>
              <Text style={[pdfTable.headCell, { flexGrow: 0.9, flexBasis: 0 }]}>Status</Text>
              <Text style={[pdfTable.headCell, { flexGrow: 2, flexBasis: 0 }]}>Reason</Text>
            </View>
            {model.virements.map((v, i) => (
              <View key={v.virementRef} style={i % 2 === 0 ? pdfTable.bodyRow : pdfTable.bodyRowAlt}>
                <Text style={[pdfTable.bodyCell, { flexGrow: 1.3, flexBasis: 0 }]}>{v.virementRef}</Text>
                <Text style={[pdfTable.bodyCell, { flexGrow: 2.2, flexBasis: 0 }]}>{v.fromLabel}</Text>
                <Text style={[pdfTable.bodyCell, { flexGrow: 2.2, flexBasis: 0 }]}>{v.toLabel}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1.2, flexBasis: 0 }]}>{ngn(v.amountNgn)}</Text>
                <Text style={[pdfTable.bodyCell, { flexGrow: 0.9, flexBasis: 0 }]}>{v.status}</Text>
                <Text style={[pdfTable.bodyCell, { flexGrow: 2, flexBasis: 0, color: C.muted }]}>{v.reason}</Text>
              </View>
            ))}
          </>
        )}

        {model.overrides.length > 0 && (
          <>
            <Section title="5 · Pre-spend guard decisions" subtitle="Every request that crossed a threshold — logged, not swallowed" />
            <View style={pdfTable.headRow} fixed>
              <Text style={[pdfTable.headCell, { flexGrow: 0.9, flexBasis: 0 }]}>GL</Text>
              <Text style={[pdfTable.headCell, { flexGrow: 1.1, flexBasis: 0 }]}>Guard</Text>
              <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1.3, flexBasis: 0 }]}>Requested</Text>
              <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1.3, flexBasis: 0 }]}>Available</Text>
              <Text style={[pdfTable.headCell, { flexGrow: 0.8, flexBasis: 0 }]}>Override</Text>
              <Text style={[pdfTable.headCell, { flexGrow: 2.4, flexBasis: 0 }]}>Reason</Text>
            </View>
            {model.overrides.map((o, i) => (
              <View key={`${o.glAccountCode}-${o.createdAt}-${i}`} style={i % 2 === 0 ? pdfTable.bodyRow : pdfTable.bodyRowAlt}>
                <Text style={[pdfTable.bodyCell, { flexGrow: 0.9, flexBasis: 0 }]}>{o.glAccountCode}</Text>
                <Text style={[pdfTable.bodyCell, { flexGrow: 1.1, flexBasis: 0, fontWeight: 700, color: o.guardStatus === 'BLOCK' ? C.red : C.orange }]}>{o.guardStatus}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1.3, flexBasis: 0 }]}>{ngn(o.requestedAmountNgn)}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1.3, flexBasis: 0 }]}>{ngn(o.availableBudgetNgn)}</Text>
                <Text style={[pdfTable.bodyCell, { flexGrow: 0.8, flexBasis: 0 }]}>{o.overrideGranted ? 'granted' : '—'}</Text>
                <Text style={[pdfTable.bodyCell, { flexGrow: 2.4, flexBasis: 0, color: C.muted }]}>{o.reason ?? '—'}</Text>
              </View>
            ))}
          </>
        )}

        <View style={{ marginTop: 12, borderTopWidth: 0.6, borderTopColor: C.line, paddingTop: 4 }}>
          <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 6.4, color: C.muted, lineHeight: 1.5 }}>
            Internal management instrument · {LEGAL_ENTITY_NAME} · generated {model.issuedAt} · every figure is read from the posted ledger and the approved budget through the enterprise budget engine · the pre-spend guard is a control, not a forecast · this pack is not a certified financial statement.
          </Text>
        </View>
      </PluckLetterheadPdfPage>
    </Document>
  );
}
