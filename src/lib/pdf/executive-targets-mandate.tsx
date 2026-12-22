import { Document, Text, View } from '@react-pdf/renderer';

import { LEGAL_ENTITY_NAME } from '@/lib/brand';
import { PDF_FONT_MONO_STACK, PDF_FONT_SANS } from '@/lib/pdf/fonts';
import PluckLetterheadPdfPage, { pluckPdfTable as pdfTable, pluckPdfType as pdfType } from '@/lib/pdf/PluckLetterheadPdfPage';

/**
 * The Executive Target Mandate — the signed artefact of a target plan.
 *
 * Printed on Pluck Agro letterhead, it lays out the plan's identity, the Board
 * resolution it was set under, the mandate narrative, the weighted attainment
 * (when observed), and the full KPI target table grouped by category with the
 * target / warning / critical / stretch thresholds and the derivation source.
 * Every number comes from the engine — the sheet is a rendering, not a
 * calculation.
 */

const C = { ink: '#14200d', muted: '#5f6b57', line: '#dde3da', green: '#0c8838', red: '#be123c', orange: '#c68a12', navy: '#111c09', soft: '#f5f7f4' } as const;

export interface TargetMandateRow {
  metricKey: string;
  category: string;
  label: string;
  direction: string;
  unit: string;
  targetValue: string;
  warningThreshold: string;
  criticalThreshold: string;
  stretchTargetValue: string | null;
  scorecardWeight: string;
  ownerRole: string | null;
  isDerivedFromBudget: boolean;
  derivedFormulaKey: string | null;
  boardResolutionRef: string;
}

export interface ExecutiveTargetsMandateModel {
  planRef: string;
  name: string;
  fiscalYear: number;
  divisionScope: string | null;
  status: string;
  boardResolutionRef: string;
  mandateNarrative: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  issuedAt: string;
  reference: string;
  preparedBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  weightedAttainmentPct: string | null;
  onTarget: number;
  watch: number;
  breach: number;
  noData: number;
  total: number;
  rows: TargetMandateRow[];
}

const CATEGORY_LABEL: Record<string, string> = {
  AGRO_EXPORT: 'Gum arabic & export',
  POULTRY_FARM: 'Poultry farm',
  WORKING_CAPITAL: 'Working capital & group ratios',
  GROUP_FINANCIAL: 'Group financial',
};

function Section({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <View style={{ marginTop: 10, marginBottom: 4, borderBottomWidth: 0.6, borderBottomColor: C.line, paddingBottom: 2 }} wrap={false}>
      <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 9, fontWeight: 700, color: C.navy, letterSpacing: 0.3 }}>{title}</Text>
      {subtitle ? <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 6.8, color: C.muted, marginTop: 1 }}>{subtitle}</Text> : null}
    </View>
  );
}

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 1.6, borderBottomWidth: 0.3, borderBottomColor: '#eef1ec' }}>
      <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 7.2, color: C.muted }}>{label}</Text>
      <Text style={{ fontFamily: PDF_FONT_MONO_STACK, fontSize: 7.2, color: C.ink, fontWeight: strong ? 700 : 400 }}>{value}</Text>
    </View>
  );
}

export default function ExecutiveTargetsMandatePdf({ model }: { model: ExecutiveTargetsMandateModel }) {
  const categories = [...new Set(model.rows.map((r) => r.category))];
  const docType = 'EXECUTIVE TARGET MANDATE';
  return (
    <Document title={`${LEGAL_ENTITY_NAME} — ${docType} ${model.planRef}`} author={LEGAL_ENTITY_NAME} subject={docType} creator={LEGAL_ENTITY_NAME}>
      <PluckLetterheadPdfPage docType={docType} reference={model.reference} date={model.issuedAt}>
        <Text style={[pdfType.paragraph, { marginBottom: 6 }]}>
          {model.name} · {model.planRef} · FY{model.fiscalYear}
          {model.divisionScope ? ` · ${model.divisionScope.replaceAll('_', ' ')}` : ' · group-wide'} · {model.status.replaceAll('_', ' ')}. Set under Board resolution {model.boardResolutionRef}.
        </Text>

        {/* Status strip */}
        <View style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }} wrap={false}>
          {[
            { label: 'On target', value: String(model.onTarget), color: C.green },
            { label: 'Watch', value: String(model.watch), color: C.orange },
            { label: 'Breach', value: String(model.breach), color: C.red },
            { label: 'No data', value: String(model.noData), color: C.muted },
            { label: 'Weighted', value: model.weightedAttainmentPct ?? '—', color: C.ink },
          ].map((m) => (
            <View key={m.label} style={{ flexGrow: 1, flexBasis: 0, borderWidth: 0.5, borderColor: C.line, borderRadius: 3, padding: 5, backgroundColor: C.soft }}>
              <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 6.2, color: C.muted, letterSpacing: 0.3 }}>{m.label.toUpperCase()}</Text>
              <Text style={{ fontFamily: PDF_FONT_MONO_STACK, fontSize: 12, fontWeight: 700, color: m.color, marginTop: 1 }}>{m.value}</Text>
            </View>
          ))}
        </View>

        <Section title="Plan particulars" />
        <Row label="Plan reference" value={model.planRef} strong />
        <Row label="Plan status" value={model.status.replaceAll('_', ' ')} />
        <Row label="Board resolution" value={model.boardResolutionRef} />
        <Row label="Fiscal year" value={String(model.fiscalYear)} />
        <Row label="Division scope" value={model.divisionScope ? model.divisionScope.replaceAll('_', ' ') : 'Group-wide'} />
        <Row label="Effective from" value={model.effectiveFrom ?? 'Not set'} />
        <Row label="Effective to" value={model.effectiveTo ?? 'Not set'} />
        <Row label="Prepared by" value={model.preparedBy} />
        <Row label="Approved by" value={model.approvedBy ?? '—'} />
        <Row label="Approved at" value={model.approvedAt ?? '—'} />
        <Row label="Targets in plan" value={String(model.total)} strong />

        {model.mandateNarrative ? (
          <>
            <Section title="Mandate narrative" />
            <Text style={[pdfType.paragraph, { lineHeight: 1.5 }]}>{model.mandateNarrative}</Text>
          </>
        ) : null}

        {categories.map((cat) => (
          <View key={cat}>
            <Section title={`Targets · ${CATEGORY_LABEL[cat] ?? cat}`} subtitle="Target / warning / critical / stretch thresholds" />
            <View style={pdfTable.headRow} fixed>
              <Text style={[pdfTable.headCell, { flexGrow: 3, flexBasis: 0 }]}>Metric</Text>
              <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1, flexBasis: 0 }]}>Target</Text>
              <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1, flexBasis: 0 }]}>Watch</Text>
              <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1, flexBasis: 0 }]}>Critical</Text>
              <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 1, flexBasis: 0 }]}>Stretch</Text>
              <Text style={[pdfTable.headCell, { textAlign: 'right', flexGrow: 0.8, flexBasis: 0 }]}>Wt</Text>
              <Text style={[pdfTable.headCell, { flexGrow: 1.4, flexBasis: 0 }]}>Owner</Text>
              <Text style={[pdfTable.headCell, { flexGrow: 1.2, flexBasis: 0 }]}>Source</Text>
            </View>
            {model.rows.filter((r) => r.category === cat).map((r, i) => (
              <View key={r.metricKey} style={i % 2 === 0 ? pdfTable.bodyRow : pdfTable.bodyRowAlt}>
                <Text style={[pdfTable.bodyCell, { flexGrow: 3, flexBasis: 0 }]}>{r.label}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1, flexBasis: 0 }]}>{r.targetValue}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1, flexBasis: 0 }]}>{r.warningThreshold}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1, flexBasis: 0 }]}>{r.criticalThreshold}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 1, flexBasis: 0 }]}>{r.stretchTargetValue ?? '—'}</Text>
                <Text style={[pdfTable.bodyCellNum, { flexGrow: 0.8, flexBasis: 0 }]}>{r.scorecardWeight}</Text>
                <Text style={[pdfTable.bodyCell, { flexGrow: 1.4, flexBasis: 0 }]}>{r.ownerRole ? r.ownerRole.replaceAll('_', ' ') : '—'}</Text>
                <Text style={[pdfTable.bodyCell, { flexGrow: 1.2, flexBasis: 0, color: r.isDerivedFromBudget ? C.green : C.muted, fontWeight: r.isDerivedFromBudget ? 700 : 400 }]}>
                  {r.isDerivedFromBudget ? `budget (${r.derivedFormulaKey ?? 'derived'})` : 'manual'}
                </Text>
              </View>
            ))}
          </View>
        ))}

        <View style={{ marginTop: 12, borderTopWidth: 0.6, borderTopColor: C.line, paddingTop: 4 }}>
          <Text style={{ fontFamily: PDF_FONT_SANS, fontSize: 6.4, color: C.muted, lineHeight: 1.5 }}>
            Internal management instrument · {LEGAL_ENTITY_NAME} · generated {model.issuedAt} · every figure is read from the governing target plan and the posted ledger · an ACTIVE_APPROVED plan governs every executive KPI card, ratio ribbon and breach badge · this sheet is not a certified financial statement.
          </Text>
        </View>
      </PluckLetterheadPdfPage>
    </Document>
  );
}
