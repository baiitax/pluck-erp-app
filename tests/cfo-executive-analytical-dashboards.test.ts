/**
 * ============================================================================
 *  BOARD KPI TARGETS (0027) + THE TWO ANALYTICAL DASHBOARDS
 *  ---------------------------------------------------------------------------
 *  Layers pinned here:
 *
 *    1. THE SCHEMA — 0027 exists, is additive-only, creates the two enums and
 *       `board_kpi_targets`, carries the directional CHECK constraints and
 *       the scope-uniqueness index, and the Prisma model matches the columns.
 *    2. THE THRESHOLD ENGINE — threshold order is validated in the metric's
 *       own direction, the resolver picks the right scope (site override >
 *       division > group, fiscal-year wins over evergreen), a classification
 *       is ON_TARGET / WATCH / BREACH / NO_DATA, and a missing actual is
 *       NO_DATA, never zero.
 *    3. THE SIMULATOR — pure and deterministic: clamping bounds a slider, the
 *       same inputs always produce the same scorecard, and a zero base yields
 *       null instead of NaN.
 *    4. THE PAGES & PDF — both dashboard routes render the analytical
 *       components, the Board targets drawer wires to the governance action,
 *       and the pack has its own PDF route (the accounting PDF type list is
 *       test-pinned and must not be extended).
 * ============================================================================
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { Decimal } from '@/lib/money';
import {
  BOARD_METRICS,
  boardMetricDefinition,
  classifyObservation,
  evaluateMetricAgainstTarget,
  formatMetricValue,
  resolveEffectiveTargetForMetric,
  validateThresholdOrder,
  type BoardTargetRow,
} from '@/services/analytics/board-targets-engine';
import {
  applyPreset,
  baselineInputs,
  baselineScenario,
  buildSimulatorPresets,
  buildSimulatorSliders,
  clampSlider,
  runScenario,
} from '@/services/analytics/simulator';
import type { SimulatorBaseline } from '@/services/analytics/types';

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
const migration = read('prisma/migrations/0027_board_kpi_targets/migration.sql');
const schema = read('prisma/schema.prisma');

// ---------------------------------------------------------------------------
//  1. 0027 migration
// ---------------------------------------------------------------------------

describe('0027 migration — additive integrity for board_kpi_targets', () => {
  it('is a substantial additive-only migration', () => {
    expect(migration.length).toBeGreaterThan(4000);
    expect(migration).toMatch(/ADDITIVE ONLY/i);
    expect(migration).not.toMatch(/\bDROP TABLE\b/i);
    expect(migration).not.toMatch(/\bDROP COLUMN\b/i);
    expect(migration).not.toMatch(/\bTRUNCATE\b/i);
    expect(migration).not.toMatch(/\bDELETE FROM\b/i);
  });

  it('creates the two governance enums idempotently', () => {
    for (const e of ['KpiTargetDirection', 'KpiTargetUnit']) {
      expect(migration, `enum ${e}`).toContain(`CREATE TYPE "${e}" AS ENUM`);
    }
    expect(migration).toContain('pg_type');
    expect(migration).toContain("'HIGHER_IS_BETTER'");
    expect(migration).toContain("'LOWER_IS_BETTER'");
    expect(migration).toContain("'TARGET_BAND'");
    expect(migration).toContain("'PERCENT'");
    expect(migration).toContain("'MONTHS'");
  });

  it('creates the table with the scope columns and FKs that point OUT', () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.board_kpi_targets \(/);
    for (const col of ['metric_key', 'category', 'label', 'description', 'division', 'farm_site_id', 'fiscal_year', 'direction', 'unit', 'target_value', 'warning_threshold', 'critical_threshold', 'band_upper_target', 'board_resolution_ref', 'version', 'is_active']) {
      expect(migration, `column ${col}`).toContain(col);
    }
    expect(migration).toContain('REFERENCES public.users');
    expect(migration).toContain('REFERENCES public.farm_sites');
  });

  it('enforces the metric key shape, the category set and the decimal scales', () => {
    expect(migration).toContain("metric_key ~ '^[A-Z][A-Z0-9_]{2,63}$'");
    expect(migration).toContain("category IN ('AGRO_EXPORT','POULTRY_FARM','WORKING_CAPITAL','GROUP_FINANCIAL')");
    expect(migration).toContain('varchar(64)');
    expect(migration).toContain('varchar(120)');
    expect(migration).toContain('numeric(18, 4)');
  });

  it('makes an inverted threshold set impossible at the database layer', () => {
    expect(migration).toMatch(/direction <> 'HIGHER_IS_BETTER'[\s\S]{0,160}target_value >= warning_threshold AND warning_threshold >= critical_threshold/);
    expect(migration).toMatch(/direction <> 'LOWER_IS_BETTER'[\s\S]{0,160}target_value <= warning_threshold AND warning_threshold <= critical_threshold/);
    expect(migration).toMatch(/direction <> 'TARGET_BAND'[\s\S]{0,320}band_upper_target IS NOT NULL[\s\S]{0,220}target_value <= band_upper_target/);
    expect(migration).toMatch(/direction = 'TARGET_BAND' OR band_upper_target IS NULL/);
    expect(migration).toMatch(/length\(btrim\(board_resolution_ref\)\) > 0/);
  });

  it('a farm-site override is only allowed on a POULTRY_FARM metric', () => {
    expect(migration).toMatch(/farm_site_id IS NULL[\s\S]{0,120}division = 'POULTRY_FARM'/);
  });

  it('adds the scope-uniqueness index that makes the upsert idempotent', () => {
    expect(migration).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS uq_board_kpi_targets_scope[\s\S]{0,200}board_kpi_targets/);
    // NULLS NOT DISTINCT so two group-evergreen rows (all-NULL scope) collide.
    expect(migration).toMatch(/metric_key, division, farm_site_id, fiscal_year\)\s*NULLS NOT DISTINCT/);
    // The enum cast is STABLE, so an expression index on it is rejected (42P17).
    const indexBlock = migration.slice(migration.indexOf('CREATE UNIQUE INDEX'), migration.indexOf('--  5. Foreign keys'));
    expect(indexBlock).not.toContain('COALESCE(');
  });

  it('the Prisma model mirrors the columns and the migration', () => {
    expect(schema).toMatch(/model BoardKpiTarget \{/);
    expect(schema).toContain('@@map("board_kpi_targets")');
    expect(schema).toContain('enum KpiTargetDirection');
    expect(schema).toContain('enum KpiTargetUnit');
    expect(schema).toMatch(/boardKpiTargets\s+BoardKpiTarget\[\]/);
  });
});

// ---------------------------------------------------------------------------
//  2. Threshold engine
// ---------------------------------------------------------------------------

const row = (over: Partial<BoardTargetRow>): BoardTargetRow => ({
  id: 'row-1',
  metricKey: 'CLEAN_MILLING_YIELD_PCT',
  category: 'AGRO_EXPORT',
  label: 'Clean milling yield',
  description: 'Clean output as a share of raw input',
  division: null,
  farmSiteId: null,
  fiscalYear: null,
  direction: 'HIGHER_IS_BETTER',
  unit: 'PERCENT',
  targetValue: '88',
  warningThreshold: '84',
  criticalThreshold: '80',
  bandUpperTarget: null,
  boardResolutionRef: 'BRD-2026-Q4-01',
  isActive: true,
  version: 1,
  ...over,
});

describe('Board threshold order validation', () => {
  it('accepts a valid HIGHER_IS_BETTER set (target ≥ warning ≥ critical)', () => {
    expect(validateThresholdOrder({ direction: 'HIGHER_IS_BETTER', targetValue: '88', warningThreshold: '84', criticalThreshold: '80', bandUpperTarget: null })).toEqual([]);
  });

  it('rejects an inverted HIGHER_IS_BETTER set', () => {
    const v = validateThresholdOrder({ direction: 'HIGHER_IS_BETTER', targetValue: '80', warningThreshold: '88', criticalThreshold: '84', bandUpperTarget: null });
    expect(v.length).toBeGreaterThan(0);
  });

  it('accepts a valid LOWER_IS_BETTER set (target ≤ warning ≤ critical)', () => {
    expect(validateThresholdOrder({ direction: 'LOWER_IS_BETTER', targetValue: '30', warningThreshold: '45', criticalThreshold: '60', bandUpperTarget: null })).toEqual([]);
  });

  it('rejects an inverted LOWER_IS_BETTER set', () => {
    const v = validateThresholdOrder({ direction: 'LOWER_IS_BETTER', targetValue: '60', warningThreshold: '45', criticalThreshold: '30', bandUpperTarget: null });
    expect(v.length).toBeGreaterThan(0);
  });

  it('a TARGET_BAND requires an upper bound above the lower target', () => {
    expect(validateThresholdOrder({ direction: 'TARGET_BAND', targetValue: '50', warningThreshold: '45', criticalThreshold: '40', bandUpperTarget: null }).length).toBeGreaterThan(0);
    expect(validateThresholdOrder({ direction: 'TARGET_BAND', targetValue: '50', warningThreshold: '45', criticalThreshold: '40', bandUpperTarget: '48' }).length).toBeGreaterThan(0);
    expect(validateThresholdOrder({ direction: 'TARGET_BAND', targetValue: '50', warningThreshold: '45', criticalThreshold: '40', bandUpperTarget: '60' })).toEqual([]);
  });
});

describe('Board target resolver — the tightest applicable scope wins', () => {
  const group = row({ id: 'group', targetValue: '88', warningThreshold: '84', criticalThreshold: '80' });
  const division = row({ id: 'division', division: 'AGRO_EXPORT', targetValue: '90', warningThreshold: '86', criticalThreshold: '82' });
  const site = row({ id: 'site', category: 'POULTRY_FARM', metricKey: 'LAYER_HEN_DAY_PRODUCTION_PCT', division: 'POULTRY_FARM', farmSiteId: 'site-a', targetValue: '84', warningThreshold: '78', criticalThreshold: '70' });
  const fy = row({ id: 'fy', fiscalYear: 2027, targetValue: '86', warningThreshold: '82', criticalThreshold: '78' });

  it('falls back to the group default when nothing tighter exists', () => {
    const resolved = resolveEffectiveTargetForMetric('CLEAN_MILLING_YIELD_PCT', [group], {});
    expect(resolved?.id).toBe('group');
  });

  it('a division default beats the group default', () => {
    const resolved = resolveEffectiveTargetForMetric('CLEAN_MILLING_YIELD_PCT', [group, division], { division: 'AGRO_EXPORT' });
    expect(resolved?.id).toBe('division');
  });

  it('a farm-site override beats the division default', () => {
    const resolved = resolveEffectiveTargetForMetric('LAYER_HEN_DAY_PRODUCTION_PCT', [group, division, site], { division: 'POULTRY_FARM', farmSiteId: 'site-a' });
    expect(resolved?.id).toBe('site');
  });

  it('a fiscal-year variant beats the evergreen row at the same scope', () => {
    const resolved = resolveEffectiveTargetForMetric('CLEAN_MILLING_YIELD_PCT', [group, fy], { fiscalYear: 2027 });
    expect(resolved?.id).toBe('fy');
  });

  it('an inactive row is never resolved', () => {
    const inactive = row({ id: 'off', isActive: false });
    expect(resolveEffectiveTargetForMetric('CLEAN_MILLING_YIELD_PCT', [inactive], {})).toBeNull();
  });
});

describe('Board metric classification never fabricates a value', () => {
  const def = boardMetricDefinition('CLEAN_MILLING_YIELD_PCT')!;

  it('a missing actual is NO_DATA, not zero', () => {
    const evaluation = evaluateMetricAgainstTarget({ metricKey: def.metricKey, target: row({}), actual: null });
    expect(evaluation.status).toBe('NO_DATA');
    expect(evaluation.actual).toBeNull();
  });

  it('HIGHER_IS_BETTER: at/above target → ON_TARGET, between warning and target → WATCH, below critical → BREACH', () => {
    expect(evaluateMetricAgainstTarget({ metricKey: def.metricKey, target: row({}), actual: '88.40' }).status).toBe('ON_TARGET');
    expect(evaluateMetricAgainstTarget({ metricKey: def.metricKey, target: row({}), actual: '85.00' }).status).toBe('WATCH');
    expect(evaluateMetricAgainstTarget({ metricKey: def.metricKey, target: row({}), actual: '79.10' }).status).toBe('BREACH');
  });

  it('a LOWER_IS_BETTER metric inverts the comparison (DSO 28 days against a 30-day target is ON_TARGET)', () => {
    const dsoDef = boardMetricDefinition('DSO_MAX_DAYS')!;
    const dsoTarget = row({ metricKey: 'DSO_MAX_DAYS', category: 'WORKING_CAPITAL', direction: 'LOWER_IS_BETTER', unit: 'DAYS', targetValue: '30', warningThreshold: '45', criticalThreshold: '60' });
    expect(evaluateMetricAgainstTarget({ metricKey: dsoDef.metricKey, target: dsoTarget, actual: '28' }).status).toBe('ON_TARGET');
    expect(evaluateMetricAgainstTarget({ metricKey: dsoDef.metricKey, target: dsoTarget, actual: '52' }).status).toBe('BREACH');
    expect(evaluateMetricAgainstTarget({ metricKey: dsoDef.metricKey, target: dsoTarget, actual: '74' }).status).toBe('BREACH');
  });

  it('classifyObservation is consistent with the evaluation direction', () => {
    expect(classifyObservation(row({}), new Decimal('88'))).toBe('ON_TARGET');
    expect(classifyObservation(row({}), new Decimal('79'))).toBe('BREACH');
    expect(classifyObservation(row({}), new Decimal('85'))).toBe('WATCH');
  });

  it('formatMetricValue renders a null as an em dash and a percent with its unit', () => {
    expect(formatMetricValue(null, 'PERCENT')).toBe('—');
    expect(formatMetricValue(new Decimal('88.4'), 'PERCENT')).toBe('88.4%');
  });

  it('every Board metric seeds a coherent threshold set in its own direction', () => {
    expect(BOARD_METRICS.length).toBe(20);
    for (const m of BOARD_METRICS) {
      const violations = validateThresholdOrder({
        direction: m.direction,
        targetValue: String(m.target),
        warningThreshold: String(m.warning),
        criticalThreshold: String(m.critical),
        bandUpperTarget: m.bandUpper === null || m.bandUpper === undefined ? null : String(m.bandUpper),
      });
      expect(violations, `${m.metricKey} threshold order`).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
//  3. The simulator is pure, deterministic and bounded
// ---------------------------------------------------------------------------

const BASELINE: SimulatorBaseline = {
  fxNgnPerUsd: '1387.00',
  fobUsdPerMt: '2400.00',
  rawGumNgnPerKg: '2900.00',
  cleanYieldPct: '88.00',
  feedCostDeltaPct: '0',
  layerHenDayPct: '82.00',
  baseline: {
    consolidatedRevenueNgn: '12000000000.00',
    consolidatedGrossProfitNgn: '3120000000.00',
    consolidatedNetMarginPct: '14.20',
    containerNetProfitNgn: '71000000.00',
    containerNetProfitUsd: '51189.62',
    containerMarginPct: '20.10',
    containerBreakevenFobUsdMt: '1980.00',
    eggCrateMarginPct: '21.50',
    cashNgn: '1450000000.00',
    avgMonthlyOpexNgn: '420000000.00',
    cashRunwayMonths: '3.45',
    enterpriseValueNgn: '5400000000.00',
    poultryRevenueNgn: '4800000000.00',
    poultryFeedCostNgn: '2650000000.00',
    poultryGrossProfitNgn: '1400000000.00',
    constants: {
      containersPerFobUnit: '1',
      mtPerContainer: '22',
      rawKgPerContainer: '25000',
      cleanKgPerContainer: '22000',
      cratesSoldPerPeriod: '200000',
      eggRevenueNgn: '4800000000.00',
      crateCostNgn: '3768000000.00',
      feedCostNgn: '2650000000.00',
      revenueShare: '0.40',
      cogsShare: '0.62',
      grossProfitShare: '0.45',
      exportRevenueNgn: '7200000000.00',
      totalAssetsNgn: '9800000000.00',
      totalLiabilitiesNgn: '4400000000.00',
      otherAssetsNgn: '0.00',
    },
  },
};

describe('stress-test simulator', () => {
  it('builds six sliders bounded around the baseline', () => {
    const sliders = buildSimulatorSliders(BASELINE);
    expect(sliders).toHaveLength(6);
    expect(sliders.map((s) => s.key)).toEqual(['fxNgnPerUsd', 'fobUsdPerMt', 'rawGumNgnPerKg', 'cleanYieldPct', 'feedCostDeltaPct', 'layerHenDayPct']);
    for (const s of sliders) {
      expect(Number(s.min)).toBeLessThan(Number(s.baselineValue));
      expect(Number(s.max)).toBeGreaterThan(Number(s.baselineValue));
    }
  });

  it('clamps a slider value into its range', () => {
    const fx = buildSimulatorSliders(BASELINE).find((s) => s.key === 'fxNgnPerUsd')!;
    expect(clampSlider(fx, '999999')).toBe(fx.max);
    expect(clampSlider(fx, '1')).toBe(fx.min);
    expect(clampSlider(fx, '1500')).toBe('1500');
    // A blank string parses as 0, which is below the floor and is clamped to min.
    expect(clampSlider(fx, '')).toBe(fx.min);
  });

  it('is deterministic — the same inputs always produce the same scorecard', () => {
    const inputs = baselineInputs(BASELINE);
    const a = runScenario(BASELINE, inputs);
    const b = runScenario(BASELINE, inputs);
    expect(a).toEqual(b);
    expect(baselineScenario(BASELINE)).toEqual(a);
  });

  it('at baseline the deltas are zero, and moving FOB up improves container profit', () => {
    const base = baselineScenario(BASELINE);
    expect(Number(base.deltas.containerNetProfitNgn)).toBe(0);
    const inputs = { ...baselineInputs(BASELINE), fobUsdPerMt: '2700' };
    const up = runScenario(BASELINE, { ...inputs, fxNgnPerUsd: BASELINE.fxNgnPerUsd });
    expect(Number(up.containerNetProfitNgn)).toBeGreaterThan(Number(base.containerNetProfitNgn));
  });

  it('a 10% clean-yield drop raises the raw material charge per container', () => {
    const base = baselineScenario(BASELINE);
    const inputs = { ...baselineInputs(BASELINE), cleanYieldPct: '78' };
    const down = runScenario(BASELINE, inputs);
    expect(Number(down.containerNetProfitNgn)).toBeLessThan(Number(base.containerNetProfitNgn));
    expect(Number(down.containerBreakevenFobUsdMt)).toBeGreaterThan(Number(base.containerBreakevenFobUsdMt));
  });

  it('a zero-denominator base yields null, never NaN', () => {
    const zero: SimulatorBaseline = {
      ...BASELINE,
      baseline: {
        ...BASELINE.baseline,
        cashNgn: '0.00',
        avgMonthlyOpexNgn: '0.00',
        cashRunwayMonths: null,
        consolidatedNetMarginPct: null,
        containerMarginPct: null,
        eggCrateMarginPct: null,
        poultryRevenueNgn: '0.00',
        poultryFeedCostNgn: '0.00',
        poultryGrossProfitNgn: '0.00',
      },
    };
    const r = runScenario(zero, baselineInputs(zero));
    for (const v of [r.consolidatedNetMarginPct, r.eggCrateMarginPct, r.containerMarginPct, r.cashRunwayMonths]) {
      expect(v === null || Number.isFinite(Number(v))).toBe(true);
    }
    expect(JSON.stringify(r)).not.toContain('NaN');
    expect(JSON.stringify(r)).not.toContain('Infinity');
  });

  it('offers presets that all stay inside the slider bounds', () => {
    const presets = buildSimulatorPresets(BASELINE);
    expect(presets.length).toBeGreaterThanOrEqual(4);
    const sliders = buildSimulatorSliders(BASELINE);
    for (const p of presets) {
      const values = applyPreset(BASELINE, p);
      for (const s of sliders) {
        expect(Number(values[s.key])).toBeGreaterThanOrEqual(Number(s.min));
        expect(Number(values[s.key])).toBeLessThanOrEqual(Number(s.max));
      }
    }
  });
});

// ---------------------------------------------------------------------------
//  4. Pages, components and the PDF route
// ---------------------------------------------------------------------------

describe('the two analytical dashboards are wired to the new engines', () => {
  const cfoPage = read('src/app/(dashboard)/page.tsx');
  const execPage = read('src/app/(dashboard)/dashboard/executive/page.tsx');

  it('the CFO Control Center renders six zones and the Board KPI grid', () => {
    for (const id of ['zone-1', 'zone-2', 'zone-3', 'zone-4', 'zone-5', 'zone-6']) expect(cfoPage).toContain(`id="${id}"`);
    expect(cfoPage).toContain('AnalyticalKpiGrid');
    expect(cfoPage).toContain('AnalyticsMasthead');
    expect(cfoPage).toContain('loadAnalyticsContext');
    expect(cfoPage).toContain('buildCfoControlCenter');
  });

  it('the Executive Command Dashboard renders four zones including the simulator', () => {
    for (const id of ['exec-1', 'exec-2', 'exec-3', 'exec-4']) expect(execPage).toContain(`id="${id}"`);
    expect(execPage).toContain('SimulatorPanel');
    expect(execPage).toContain('buildExecutiveCommand');
  });

  it('every overflow-x-auto on either page carries print:overflow-visible', () => {
    for (const [name, src] of [['cfo', cfoPage], ['exec', execPage]] as const) {
      const hits = [...src.matchAll(/overflow-x-auto/g)].length;
      const guarded = [...src.matchAll(/overflow-x-auto print:overflow-visible/g)].length;
      expect(guarded, `${name}: every overflow-x-auto must carry print:overflow-visible`).toBe(hits);
    }
  });

  it('the Board targets drawer is wired to the governance action and requires a resolution reference', () => {
    const drawer = read('src/components/analytics/BoardTargetsDrawer.tsx');
    expect(drawer).toContain('upsertBoardKpiTargetsBatchAction');
    expect(drawer).toContain('resetBoardKpiTargetDefaultAction');
    expect(drawer).toMatch(/resolutionRef\.trim\(\)\.length < 3|recommendation|Board resolution/i);
  });

  it('the provenance drawer shows the formula, the target scorecard and the journal lines', () => {
    const prov = read('src/components/analytics/MetricProvenanceDrawer.tsx');
    for (const token of ['Formula', 'Board target scorecard', 'Divisional attribution', 'Journal lines behind the number']) {
      expect(prov).toContain(token);
    }
  });

  it('the PDF pack has its own route and does not extend the pinned accounting PDF type list', () => {
    const route = read('src/app/api/pdf/cfo-executive-pack/route.tsx');
    expect(route).toContain("runtime = 'nodejs'");
    expect(route).toContain("dynamic = 'force-dynamic'");
    expect(route).toContain('getCurrentUser');
    expect(route).toContain('accounting.read');
    expect(route).toContain('registerPdfFonts');
    expect(route).toContain('application/pdf');
    expect(route).toContain("Cache-Control");
    // The shared accounting route stays untouched.
    const accountingRoute = read('src/app/api/pdf/accounting/[type]/route.tsx');
    expect(accountingRoute).not.toContain('cfo-executive-pack');
  });
});

// ---------------------------------------------------------------------------
//  5. Regression — the CONSOLIDATED view must resolve a division metric
// ---------------------------------------------------------------------------

describe('regression: a division-scoped Board metric resolves on the consolidated view', () => {
  const divisionRow = row({ id: 'agro', division: 'AGRO_EXPORT', targetValue: '88', warningThreshold: '84', criticalThreshold: '80' });
  const groupRow = row({ id: 'group', division: null, targetValue: '85', warningThreshold: '80', criticalThreshold: '75' });

  it('falls back to the division row when no group-wide row exists', () => {
    const resolved = resolveEffectiveTargetForMetric('CLEAN_MILLING_YIELD_PCT', [divisionRow], { division: null });
    expect(resolved?.id).toBe('agro');
  });

  it('prefers a group-wide row over a division row at the consolidated scope', () => {
    const resolved = resolveEffectiveTargetForMetric('CLEAN_MILLING_YIELD_PCT', [divisionRow, groupRow], { division: null });
    expect(resolved?.id).toBe('group');
  });

  it('a POULTRY_FARM row still cannot serve an AGRO_EXPORT request', () => {
    const poultryRow = row({ id: 'poultry', division: 'POULTRY_FARM' });
    expect(resolveEffectiveTargetForMetric('CLEAN_MILLING_YIELD_PCT', [poultryRow], { division: 'AGRO_EXPORT' })).toBeNull();
  });

  it('the consolidated view still prefers the site override for a site request', () => {
    const siteRow = row({ id: 'site', category: 'POULTRY_FARM', metricKey: 'LAYER_HEN_DAY_PRODUCTION_PCT', division: 'POULTRY_FARM', farmSiteId: 'site-a' });
    const resolved = resolveEffectiveTargetForMetric('LAYER_HEN_DAY_PRODUCTION_PCT', [siteRow], { division: 'POULTRY_FARM', farmSiteId: 'site-a' });
    expect(resolved?.id).toBe('site');
  });
});
