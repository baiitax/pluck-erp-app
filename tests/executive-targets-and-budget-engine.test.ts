import { describe, expect, it, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Decimal } from '@/lib/money';
import {
  attainmentFor,
  buildBudgetSyncRevisions,
  computeBudgetImpliedTargets,
  computeWeightedAttainment,
  detectTargetBudgetMismatches,
  formatAttainment,
  formatImpliedValue,
  IMPLIED_TO_BOARD_METRIC,
  MARGIN_MISMATCH_PP,
  YIELD_MISMATCH_PP,
  mismatchToleranceFor,
  safeDivide,
  safeRatioPct,
} from '@/services/fpa/executive-target-engine';
import {
  BACK_LOADED_CURVE,
  BUDGET_TEMPLATE_COLUMNS,
  compileOperationalDriversToBudgetLines,
  computeComprehensiveBudgetVariance,
  DRIVER_COMPILATION_RULES,
  evaluatePreSpendBudgetGuard,
  FRONT_LOADED_CURVE,
  GUM_SEASONAL_CURVE,
  moneyCell,
  parseBudgetUploadRows,
  prefillBudgetFromPriorYearActuals,
  spreadAnnualAccountBudget,
  type BudgetVarianceLineInput,
  type SpreadMethod,
} from '@/services/fpa/enterprise-budget-engine';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

const migration = read('prisma/migrations/0028_fpa_targets_and_budgets/migration.sql');
const schema = read('prisma/schema.prisma');

// ---------------------------------------------------------------------------
//  1. The additive 0028 migration
// ---------------------------------------------------------------------------

describe('0028 migration — additive integrity for FP&A targets & budgets', () => {
  it('is additive-only and self-declares so', () => {
    expect(migration.length).toBeGreaterThan(8000);
    expect(migration).toMatch(/ADDITIVE ONLY/i);
    expect(migration).not.toMatch(/\bDROP TABLE\b/i);
    expect(migration).not.toMatch(/\bDROP COLUMN\b/i);
    expect(migration).not.toMatch(/\bTRUNCATE\b/i);
    expect(migration).not.toMatch(/\bDELETE FROM\b/i);
  });

  it('extends the two existing enums in place with ADD VALUE IF NOT EXISTS', () => {
    for (const v of ['IN_REVIEW', 'PENDING_APPROVAL', 'LOCKED_CLOSED', 'REJECTED', 'SUPERSEDED']) {
      expect(migration, `BudgetStatus.${v}`).toContain(`ALTER TYPE "BudgetStatus" ADD VALUE IF NOT EXISTS '${v}'`);
    }
    expect(migration).toContain(`ALTER TYPE "KpiTargetUnit" ADD VALUE IF NOT EXISTS 'MT'`);
  });

  it('creates the ExecutiveTargetPlanStatus lifecycle enum idempotently', () => {
    expect(migration).toContain('ExecutiveTargetPlanStatus');
    expect(migration).toContain('pg_type');
    for (const v of ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE_APPROVED', 'SUPERSEDED', 'ARCHIVED']) {
      expect(migration, `plan status ${v}`).toContain(`'${v}'`);
    }
  });

  it('creates the five new tables with the canonical names', () => {
    for (const table of [
      'executive_target_plans',
      'executive_kpi_target_revisions',
      'budget_operational_drivers',
      'budget_virements',
      'budget_override_logs',
    ]) {
      expect(migration, `table ${table}`).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table} \\(`));
    }
  });

  it('extends board_kpi_targets additively with plan linkage, stretch, derivation, weight and owner', () => {
    for (const col of ['plan_id', 'stretch_target_value', 'is_derived_from_budget', 'derived_formula_key', 'scorecard_weight', 'owner_role']) {
      expect(migration, `column ${col}`).toContain(`ADD COLUMN IF NOT EXISTS ${col}`);
    }
  });

  it('extends budget_headers with versioning, planning assumptions, enforcement and stamps', () => {
    for (const col of ['version_type', 'parent_baseline_budget_id', 'planning_fx_rate_usd_ngn', 'inflation_escalation_pct', 'enforcement_mode', 'watch_utilization_pct', 'submitted_by_id', 'reviewed_by_id', 'locked_at']) {
      expect(migration, `column ${col}`).toContain(`ADD COLUMN IF NOT EXISTS ${col}`);
    }
    expect(migration).toContain('watch_utilization_pct');
  });

  it('extends budget_lines with virement net, revised amount, spread method and commentary', () => {
    for (const col of ['virement_net_ngn', 'revised_amount_ngn', 'spread_method', 'variance_commentary']) {
      expect(migration, `column ${col}`).toContain(`ADD COLUMN IF NOT EXISTS ${col}`);
    }
    // The identity CHECK — revised = original + virement net.
    expect(migration).toContain('CHECK (revised_amount_ngn = budget_amount_ngn + virement_net_ngn)');
    expect(migration).toContain('chk_budget_line_revised_identity');
    // Back-fill statement exists for pre-existing rows.
    expect(migration).toMatch(/UPDATE public\.budget_lines[\s\S]{0,160}SET revised_amount_ngn = budget_amount_ngn \+ COALESCE\(virement_net_ngn, 0\)/);
  });

  it('enforces the reference shapes for TGT / VIR', () => {
    expect(migration).toContain("plan_ref ~ '^TGT-[0-9]{4}-[0-9]{2,4}$'");
    expect(migration).toContain("virement_ref ~ '^VIR-[0-9]{4}-[0-9]{2,4}$'");
  });

  it('enforces the enforcement-mode and version-type domains', () => {
    expect(migration).toContain("enforcement_mode IN ('ADVISORY_WARNING','SOFT_BLOCK_REQUIRES_CFO_OVERRIDE','STRICT_HARD_CAP')");
    expect(migration).toContain("version_type IN ('BASELINE','REFORECAST','ROLLING','SUPPLEMENTARY')");
  });

  it('uses a partial unique index (NULLS NOT DISTINCT) for one ACTIVE_APPROVED plan and budget per scope', () => {
    expect(migration).toContain("CREATE UNIQUE INDEX IF NOT EXISTS uq_exec_target_plans_active_scope");
    expect(migration).toContain("CREATE UNIQUE INDEX IF NOT EXISTS uq_budget_headers_active_scope");
    expect(migration).toContain('NULLS NOT DISTINCT');
    expect(migration).toMatch(/NULLS NOT DISTINCT\s+WHERE status = 'ACTIVE_APPROVED'/);
    // Never an expression index over an enum cast (STABLE, not IMMUTABLE): the
    // comment explains this, but no executable line may use it.
    const executable = migration.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    expect(executable).not.toContain('COALESCE(division_scope::text');
    expect(executable).not.toMatch(/CREATE UNIQUE INDEX[^;]*COALESCE\(/);
  });

  it('makes the derivation and stretch integrity impossible to violate at the DB layer', () => {
    expect(migration).toContain('chk_board_kpi_target_derivation');
    expect(migration).toContain('is_derived_from_budget = FALSE OR (derived_formula_key IS NOT NULL');
    expect(migration).toContain('chk_board_kpi_target_stretch');
    expect(migration).toContain('chk_budget_virement_distinct_gl');
    expect(migration).toContain('chk_budget_driver_key');
  });

  it('the Prisma schema mirrors the new models and columns', () => {
    for (const model of ['ExecutiveTargetPlan', 'ExecutiveKpiTargetRevision', 'BudgetOperationalDriver', 'BudgetVirement', 'BudgetOverrideLog']) {
      expect(schema, `model ${model}`).toMatch(new RegExp(`model ${model} \\{`));
    }
    expect(schema).toMatch(/enum ExecutiveTargetPlanStatus \{/);
    expect(schema).toMatch(/enum BudgetStatus \{[\s\S]{0,200}PENDING_APPROVAL/);
    expect(schema).toMatch(/enum KpiTargetUnit \{[\s\S]{0,200}\bMT\b/);
    expect(schema).toContain('model ExecutiveTargetPlan {');
    expect(schema).toContain('linkedBudgetHeaderId');
    expect(schema).toContain('autoSyncFinancialTargets');
    expect(schema).toContain('enforcementMode');
    expect(schema).toContain('revisedAmountNgn');
    expect(schema).toContain('virementNetNgn');
  });
});

// ---------------------------------------------------------------------------
//  2. Ratio safety — a zero denominator is NO_BASELINE, never Infinity/NaN
// ---------------------------------------------------------------------------

describe('zero-denominator safety', () => {
  it('safeRatioPct returns {pct:null,status:NO_BASELINE} on a zero denominator', () => {
    expect(safeRatioPct(new Decimal(10), new Decimal(0))).toEqual({ pct: null, status: 'NO_BASELINE' });
    expect(safeRatioPct(new Decimal(0), new Decimal(0))).toEqual({ pct: null, status: 'NO_BASELINE' });
  });
  it('safeRatioPct is ROUND_HALF_UP to one decimal on a real base', () => {
    const r = safeRatioPct(new Decimal(1), new Decimal(3));
    expect(r.status).toBe('OK');
    expect(r.pct?.toFixed(1)).toBe('33.3');
  });
  it('safeDivide is null on a zero denominator and rounds HALF_UP', () => {
    expect(safeDivide(new Decimal(5), new Decimal(0))).toBeNull();
    expect(safeDivide(new Decimal('0.00005'), new Decimal(1), 4)?.toString()).toBe('0.0001');
  });
});

// ---------------------------------------------------------------------------
//  3. The 12-month spread and the kobo plug invariant
// ---------------------------------------------------------------------------

describe('12-month spread — SUM(month1..12) === annual to the kobo', () => {
  const methods: SpreadMethod[] = ['EVEN_12', 'GUM_SEASONAL_CURVE', 'FRONT_LOADED', 'BACK_LOADED'];

  it.each(methods)('%s closes to the exact annual for a range of amounts', (method) => {
    for (const annual of ['100', '1000.01', '1234567.89', '0.01', '1000000', '207.37', '999999999.99']) {
      const r = spreadAnnualAccountBudget(annual, method);
      expect(r.months).toHaveLength(12);
      const sum = r.months.reduce((s, m) => s.plus(m), new Decimal(0));
      expect(sum.toFixed(2), `${method} ${annual}`).toBe(new Decimal(annual).toFixed(2));
      expect(r.total.toFixed(2)).toBe(new Decimal(annual).toFixed(2));
    }
  });

  it('carries a deterministic final-month plug (the residual after 11 rounded shares)', () => {
    const r = spreadAnnualAccountBudget('100', 'EVEN_12');
    // 11 months of 8.33 = 91.63; the 12th is 8.37 — the 0.04 plug lands there.
    expect(r.months[0]!.toFixed(2)).toBe('8.33');
    expect(r.months[11]!.toFixed(2)).toBe('8.37');
    expect(r.plug.toFixed(2)).toBe('0.04');
  });

  it('a zero annual spreads to twelve zero months', () => {
    const r = spreadAnnualAccountBudget('0', 'GUM_SEASONAL_CURVE');
    expect(r.months.every((m) => m.isZero())).toBe(true);
    expect(r.total.isZero()).toBe(true);
  });

  it('the gum seasonal curve peaks in the dry-season tapping window and thins in the rains', () => {
    expect(GUM_SEASONAL_CURVE).toHaveLength(12);
    // Jan (index 0) and Nov (index 10) are heavier than Jul (index 6).
    expect(GUM_SEASONAL_CURVE[0]!).toBeGreaterThan(GUM_SEASONAL_CURVE[6]!);
    expect(GUM_SEASONAL_CURVE[10]!).toBeGreaterThan(GUM_SEASONAL_CURVE[6]!);
    expect(FRONT_LOADED_CURVE[0]).toBeGreaterThan(FRONT_LOADED_CURVE[11]!);
    expect(BACK_LOADED_CURVE[11]).toBeGreaterThan(BACK_LOADED_CURVE[0]!);
  });

  it('the seasonal curve weights a heavy month above an even split', () => {
    const gum = spreadAnnualAccountBudget('12000', 'GUM_SEASONAL_CURVE');
    const even = spreadAnnualAccountBudget('12000', 'EVEN_12');
    expect(gum.months[0]!.gt(even.months[0]!)).toBe(true);
    expect(gum.months[10]!.gt(even.months[10]!)).toBe(true);
    expect(gum.months[6]!.lt(even.months[6]!)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
//  4. Driver compilation
// ---------------------------------------------------------------------------

describe('compileOperationalDriversToBudgetLines', () => {
  it('lands each driver on its canonical GL code', () => {
    const out = compileOperationalDriversToBudgetLines([
      { driverKey: 'FOB_CONTAINER', driverQuantity: 20, rateNgn: 45000000, division: 'AGRO_EXPORT' },
      { driverKey: 'FREIGHT_CONTAINER', driverQuantity: 20, rateNgn: 2500000, division: 'AGRO_EXPORT' },
      { driverKey: 'EGG_CRATE', driverQuantity: 50000, rateNgn: 4200, division: 'POULTRY_FARM' },
      { driverKey: 'WORKFORCE_HEADCOUNT', driverQuantity: 40, rateNgn: 900000, division: 'CORPORATE_HQ' },
    ]);
    const byCode = new Map(out.map((l) => [l.glAccountCode, l] as const));
    expect(byCode.get('4110')?.annualAmountNgn.toFixed(2)).toBe('900000000.00');
    expect(byCode.get('5120')?.annualAmountNgn.toFixed(2)).toBe('50000000.00');
    expect(byCode.get('4130')?.annualAmountNgn.toFixed(2)).toBe('210000000.00');
    expect(byCode.get('6110')?.annualAmountNgn.toFixed(2)).toBe('36000000.00');
    expect(byCode.get('4110')?.accountSide).toBe('REVENUE');
    expect(byCode.get('5120')?.accountSide).toBe('COST');
  });

  it('drops a zero-quantity driver and skips an unknown driver key', () => {
    const out = compileOperationalDriversToBudgetLines([
      { driverKey: 'FOB_CONTAINER', driverQuantity: 0, rateNgn: 45000000, division: 'AGRO_EXPORT' },
      { driverKey: 'MADE_UP_DRIVER', driverQuantity: 10, rateNgn: 100, division: 'AGRO_EXPORT' },
    ]);
    expect(out).toEqual([]);
  });

  it('the compilation rules cover the 7 canonical account codes from the spec', () => {
    const codes = new Set(DRIVER_COMPILATION_RULES.map((r) => r.glAccountCode));
    for (const code of ['4110', '5110', '5120', '6110', '4130', '4140', '5130']) {
      expect(codes.has(code), `rule for ${code}`).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
//  5. Prior-year prefill
// ---------------------------------------------------------------------------

describe('prefillBudgetFromPriorYearActuals', () => {
  it('escalates a prior-year actual by the inflation rate', () => {
    const out = prefillBudgetFromPriorYearActuals(
      [{ glAccountId: 'a1', glAccountCode: '5210', division: 'CORPORATE_HQ', priorYearActualNgn: 1000000 }],
      10,
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.proposedAnnualNgn.toFixed(2)).toBe('1100000.00');
  });

  it('returns an empty array when there are no prior-year actuals (never fabricates)', () => {
    expect(prefillBudgetFromPriorYearActuals([], 10)).toEqual([]);
  });

  it('skips a zero actual and carries a credit (negative) actual through', () => {
    const out = prefillBudgetFromPriorYearActuals(
      [
        { glAccountId: 'a1', glAccountCode: '5220', division: 'CORPORATE_HQ', priorYearActualNgn: 0 },
        { glAccountId: 'a2', glAccountCode: '4110', division: 'AGRO_EXPORT', priorYearActualNgn: -5000 },
      ],
      0,
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.proposedAnnualNgn.toFixed(2)).toBe('-5000.00');
  });
});

// ---------------------------------------------------------------------------
//  6. Comprehensive variance with encumbrances and flex split
// ---------------------------------------------------------------------------

describe('computeComprehensiveBudgetVariance', () => {
  const baseLines: BudgetVarianceLineInput[] = [
    { glAccountCode: '5210', glAccountName: 'Salaries', glAccountType: 'EXPENSE', division: 'CORPORATE_HQ', budgetNgn: 1000000, actualNgn: 400000, encumbranceNgn: 200000 },
    { glAccountCode: '6220', glAccountName: 'Rent', glAccountType: 'EXPENSE', division: 'CORPORATE_HQ', budgetNgn: 0, actualNgn: 50000, encumbranceNgn: 0 },
  ];

  it('treats budget − actual − encumbrance as available and flags a zero-budget line', () => {
    const v = computeComprehensiveBudgetVariance(baseLines);
    const salary = v.lines.find((l) => l.glAccountCode === '5210')!;
    expect(salary.availableNgn.toFixed(2)).toBe('400000.00');
    expect(salary.utilizationPct?.toFixed(1)).toBe('60.0');
    expect(salary.status).toBe('UNDER');
    const rent = v.lines.find((l) => l.glAccountCode === '6220')!;
    expect(rent.status).toBe('NO_BUDGET');
    expect(rent.utilizationPct).toBeNull();
    expect(v.totals.availableNgn.toFixed(2)).toBe('350000.00');
  });

  it('marks a line OVER when actual plus encumbrance exceeds budget', () => {
    const v = computeComprehensiveBudgetVariance([
      { glAccountCode: '5210', glAccountName: 'Salaries', glAccountType: 'EXPENSE', division: 'CORPORATE_HQ', budgetNgn: 1000000, actualNgn: 800000, encumbranceNgn: 300000 },
    ]);
    expect(v.lines[0]!.status).toBe('OVER');
    expect(v.overBudgetLines).toBe(1);
    expect(v.lines[0]!.availableNgn.toFixed(2)).toBe('-100000.00');
  });

  it('splits the variance into volume and spending when volume data is present', () => {
    const v = computeComprehensiveBudgetVariance([
      { glAccountCode: '5130', glAccountName: 'Feed', glAccountType: 'EXPENSE', division: 'POULTRY_FARM', budgetNgn: 1000000, actualNgn: 1200000, budgetVolume: 1000, actualVolume: 1100 },
    ]);
    const l = v.lines[0]!;
    // budget rate = 1000/unit; volume variance = (1100-1000)*1000 = +100000; variance = +200000; spending = +100000.
    expect(l.flexVolumeVarianceNgn?.toFixed(2)).toBe('100000.00');
    expect(l.flexSpendingVarianceNgn?.toFixed(2)).toBe('100000.00');
  });

  it('leaves the flex split null when no volume data is supplied', () => {
    const v = computeComprehensiveBudgetVariance([
      { glAccountCode: '5210', glAccountName: 'Salaries', glAccountType: 'EXPENSE', division: 'CORPORATE_HQ', budgetNgn: 1000, actualNgn: 900 },
    ]);
    expect(v.lines[0]!.flexVolumeVarianceNgn).toBeNull();
    expect(v.lines[0]!.flexSpendingVarianceNgn).toBeNull();
  });
});

// ---------------------------------------------------------------------------
//  7. Pre-spend budget guard — all three enforcement modes
// ---------------------------------------------------------------------------

describe('evaluatePreSpendBudgetGuard', () => {
  it('OK when within budget and below the watch threshold', () => {
    const g = evaluatePreSpendBudgetGuard({ requestedAmountNgn: 100, budgetNgn: 1000, enforcementMode: 'ADVISORY_WARNING' });
    expect(g.status).toBe('OK');
    expect(g.allow).toBe(true);
  });

  it('WATCH when the request takes the budget past the watch threshold', () => {
    const g = evaluatePreSpendBudgetGuard({ requestedAmountNgn: 900, budgetNgn: 1000, enforcementMode: 'ADVISORY_WARNING', watchUtilizationPct: 85 });
    expect(g.status).toBe('WATCH');
    expect(g.allow).toBe(true);
    expect(g.utilizationAfterPct?.toFixed(1)).toBe('90.0');
  });

  it('ADVISORY_WARNING allows an overrun but flags WARN', () => {
    const g = evaluatePreSpendBudgetGuard({ requestedAmountNgn: 1200, budgetNgn: 1000, enforcementMode: 'ADVISORY_WARNING' });
    expect(g.status).toBe('WARN');
    expect(g.allow).toBe(true);
    expect(g.requiresCfoOverride).toBe(false);
  });

  it('SOFT_BLOCK blocks until a CFO override is granted', () => {
    const blocked = evaluatePreSpendBudgetGuard({ requestedAmountNgn: 1200, budgetNgn: 1000, enforcementMode: 'SOFT_BLOCK_REQUIRES_CFO_OVERRIDE' });
    expect(blocked.status).toBe('BLOCK');
    expect(blocked.allow).toBe(false);
    expect(blocked.requiresCfoOverride).toBe(true);
    const granted = evaluatePreSpendBudgetGuard({ requestedAmountNgn: 1200, budgetNgn: 1000, enforcementMode: 'SOFT_BLOCK_REQUIRES_CFO_OVERRIDE', cfoOverrideGranted: true });
    expect(granted.status).toBe('WARN');
    expect(granted.allow).toBe(true);
  });

  it('STRICT_HARD_CAP blocks with no override available', () => {
    const g = evaluatePreSpendBudgetGuard({ requestedAmountNgn: 1200, budgetNgn: 1000, enforcementMode: 'STRICT_HARD_CAP', cfoOverrideGranted: true });
    expect(g.status).toBe('BLOCK');
    expect(g.allow).toBe(false);
  });

  it('NO_BUDGET when budget is zero and a real amount is requested', () => {
    const g = evaluatePreSpendBudgetGuard({ requestedAmountNgn: 100, budgetNgn: 0, enforcementMode: 'ADVISORY_WARNING' });
    expect(g.status).toBe('NO_BUDGET');
    expect(g.utilizationAfterPct).toBeNull();
    expect(g.allow).toBe(false);
  });

  it('counts already-spent and encumbrance against the budget', () => {
    const g = evaluatePreSpendBudgetGuard({ requestedAmountNgn: 100, budgetNgn: 1000, actualToDateNgn: 800, encumbranceToDateNgn: 150, enforcementMode: 'ADVISORY_WARNING' });
    expect(g.status).toBe('WARN'); // 1050 committed after the request
    expect(g.allow).toBe(true);
  });
});

// ---------------------------------------------------------------------------
//  8. Budget-implied targets + mismatch detection
// ---------------------------------------------------------------------------

describe('computeBudgetImpliedTargets', () => {
  const accounts = new Map<string, Decimal>([
    ['4110', new Decimal(100000000)],
    ['5110', new Decimal(60000000)],
    ['5210', new Decimal(12000000)],
    ['6110', new Decimal(6000000)],
    ['6230', new Decimal(2000000)],
  ]);

  it('derives gross margin, workforce cost ceiling and monthly opex burn', () => {
    const implied = computeBudgetImpliedTargets({ accounts: { byCode: accounts } });
    expect(implied.get('GROSS_MARGIN_PCT')?.value?.toFixed(1)).toBe('40.0');
    expect(implied.get('GROSS_MARGIN_PCT')?.status).toBe('OK');
    // workforce = 5210 + 6110 + 6230 = 20,000,000 / revenue 100M = 20.0% ceiling
    expect(implied.get('WORKFORCE_COST_MAX_PCT')?.value?.toFixed(1)).toBe('20.0');
    // opex = 5210 + 6110 + 6230 = 20,000,000 ÷ 12 = 1,666,666.67
    expect(implied.get('MONTHLY_OPEX_BURN_CEILING_NGN')?.value?.toFixed(2)).toBe('1666666.67');
  });

  it('returns NO_BASELINE for a derived metric whose denominator is zero', () => {
    const implied = computeBudgetImpliedTargets({ accounts: { byCode: new Map([['5110', new Decimal(500)]]) } });
    expect(implied.get('GROSS_MARGIN_PCT')).toMatchObject({ value: null, status: 'NO_BASELINE' });
    expect(implied.get('WORKFORCE_COST_MAX_PCT')).toMatchObject({ value: null, status: 'NO_BASELINE' });
  });

  it('derives ROCE only when an equity base is supplied', () => {
    const noEquity = computeBudgetImpliedTargets({ accounts: { byCode: accounts } });
    expect(noEquity.get('ANNUALIZED_ROCE_PCT')).toMatchObject({ value: null, status: 'NO_BASELINE' });
    const withEquity = computeBudgetImpliedTargets({ accounts: { byCode: accounts }, equityBaseNgn: new Decimal(40000000) });
    // operating profit = 100M - 60M - 20M = 20M / 40M = 50.0%
    expect(withEquity.get('ANNUALIZED_ROCE_PCT')?.value?.toFixed(1)).toBe('50.0');
  });

  it('maps every derivable implied metric onto a Board metric key', () => {
    const implied = computeBudgetImpliedTargets({ accounts: { byCode: accounts } });
    for (const key of implied.keys()) {
      expect((IMPLIED_TO_BOARD_METRIC as Record<string, string>)[key], `mapping for ${key}`).toBeTruthy();
    }
  });
});

describe('detectTargetBudgetMismatches', () => {
  const targets = new Map<string, never>();
  const row = (metricKey: string, targetValue: string, offset: string): never => (targets as unknown as Map<string, never>).get(metricKey) ?? (() => {
    const r = { id: metricKey, metricKey, label: metricKey, category: 'AGRO_EXPORT', description: '', division: null, farmSiteId: null, fiscalYear: 2026, direction: 'HIGHER_IS_BETTER', unit: 'PERCENT', targetValue, warningThreshold: String(Number(targetValue) - Number(offset)), criticalThreshold: String(Number(targetValue) - 2 * Number(offset)), bandUpperTarget: null, boardResolutionRef: 'BRD', isActive: true, version: 1 };
    (targets as unknown as Map<string, typeof r>).set(metricKey, r);
    return r as never;
  })();

  row('CONSOLIDATED_GROSS_MARGIN_PCT', '40.0', '1');
  row('CLEAN_MILLING_YIELD_PCT', '88.0', '2');

  it('flags a margin gap above 1.5pp', () => {
    const implied = new Map([
      ['GROSS_MARGIN_PCT', { metricKey: 'GROSS_MARGIN_PCT', value: new Decimal(35.0), status: 'OK' as const, derivation: 'x', unit: 'PERCENT' as const, direction: 'HIGHER_IS_BETTER' as const }],
    ]);
    const mismatches = detectTargetBudgetMismatches(targets as never, implied);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]!.metricKey).toBe('GROSS_MARGIN_PCT');
    expect(mismatches[0]!.kind).toBe('MARGIN');
    expect(mismatches[0]!.gap.toFixed(1)).toBe('5.0');
  });

  it('does NOT flag a gap inside the 1.5pp margin tolerance', () => {
    const implied = new Map([
      ['GROSS_MARGIN_PCT', { metricKey: 'GROSS_MARGIN_PCT', value: new Decimal(39.0), status: 'OK' as const, derivation: 'x', unit: 'PERCENT' as const, direction: 'HIGHER_IS_BETTER' as const }],
    ]);
    expect(detectTargetBudgetMismatches(targets as never, implied)).toHaveLength(0);
  });

  it('flags a yield gap above 2.0pp and uses the yield tolerance', () => {
    const implied = new Map([
      ['CLEAN_MILLING_YIELD_PCT', { metricKey: 'CLEAN_MILLING_YIELD_PCT', value: new Decimal(84.0), status: 'OK' as const, derivation: 'x', unit: 'PERCENT' as const, direction: 'HIGHER_IS_BETTER' as const }],
    ]);
    const mismatches = detectTargetBudgetMismatches(targets as never, implied);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]!.kind).toBe('YIELD');
    expect(mismatches[0]!.tolerancePp.toString()).toBe(YIELD_MISMATCH_PP.toString());
  });

  it('uses 1.5pp for a margin and 2.0pp for a yield by metric key', () => {
    expect(mismatchToleranceFor('CONSOLIDATED_GROSS_MARGIN_PCT')).toEqual({ tolerancePp: MARGIN_MISMATCH_PP, kind: 'MARGIN' });
    expect(mismatchToleranceFor('CLEAN_MILLING_YIELD_PCT')).toEqual({ tolerancePp: YIELD_MISMATCH_PP, kind: 'YIELD' });
  });
});

describe('buildBudgetSyncRevisions', () => {
  it('produces a revision only when the target actually moves, preserving threshold spacing', () => {
    const row = {
      id: 't1', metricKey: 'CONSOLIDATED_GROSS_MARGIN_PCT', label: 'Gross margin', category: 'GROUP_FINANCIAL', description: '', division: null,
      farmSiteId: null, fiscalYear: 2026, direction: 'HIGHER_IS_BETTER', unit: 'PERCENT', targetValue: '40', warningThreshold: '36', criticalThreshold: '32',
      bandUpperTarget: null, boardResolutionRef: 'BRD', isActive: true, version: 1,
    };
    const targets = new Map([['CONSOLIDATED_GROSS_MARGIN_PCT', row]]);
    const implied = new Map([
      ['GROSS_MARGIN_PCT', { metricKey: 'GROSS_MARGIN_PCT', value: new Decimal(45.0), status: 'OK' as const, derivation: 'x', unit: 'PERCENT' as const, direction: 'HIGHER_IS_BETTER' as const }],
    ]);
    const revs = buildBudgetSyncRevisions(targets as never, implied, 'Budget BDG-2026-01');
    expect(revs).toHaveLength(1);
    expect(revs[0]!.newTargetValue.toFixed(2)).toBe('45.00');
    // spacing preserved: warning stays 4 below, critical stays 8 below
    expect(revs[0]!.newWarning?.toFixed(2)).toBe('41.00');
    expect(revs[0]!.newCritical?.toFixed(2)).toBe('37.00');
    expect(revs[0]!.source).toBe('BUDGET_DERIVED');
  });

  it('produces no revision when the target already equals the implied value', () => {
    const row = { id: 't1', metricKey: 'CONSOLIDATED_GROSS_MARGIN_PCT', label: 'Gross margin', category: 'GROUP_FINANCIAL', description: '', division: null, farmSiteId: null, fiscalYear: 2026, direction: 'HIGHER_IS_BETTER', unit: 'PERCENT', targetValue: '45', warningThreshold: '41', criticalThreshold: '37', bandUpperTarget: null, boardResolutionRef: 'BRD', isActive: true, version: 1 };
    const targets = new Map([['CONSOLIDATED_GROSS_MARGIN_PCT', row]]);
    const implied = new Map([['GROSS_MARGIN_PCT', { metricKey: 'GROSS_MARGIN_PCT', value: new Decimal(45.0), status: 'OK' as const, derivation: 'x', unit: 'PERCENT' as const, direction: 'HIGHER_IS_BETTER' as const }]]);
    expect(buildBudgetSyncRevisions(targets as never, implied)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
//  9. Weighted attainment
// ---------------------------------------------------------------------------

describe('computeWeightedAttainment', () => {
  const mkTarget = (metricKey: string, targetValue: string, weight: string, direction = 'HIGHER_IS_BETTER') => ({
    id: metricKey, metricKey, label: metricKey, category: 'AGRO_EXPORT', description: '', division: null, farmSiteId: null, fiscalYear: 2026,
    direction, unit: 'PERCENT', targetValue, warningThreshold: String(Number(targetValue) * 0.9), criticalThreshold: String(Number(targetValue) * 0.8),
    bandUpperTarget: null, boardResolutionRef: 'BRD', isActive: true, version: 1, scorecardWeight: weight,
  });

  it('weights a line by scorecardWeight and averages over the weighted lines', () => {
    const out = computeWeightedAttainment([
      { metricKey: 'CLEAN_MILLING_YIELD_PCT', actual: 110, target: mkTarget('CLEAN_MILLING_YIELD_PCT', '88', '50') as never },
      { metricKey: 'CONSOLIDATED_GROSS_MARGIN_PCT', actual: 20, target: mkTarget('CONSOLIDATED_GROSS_MARGIN_PCT', '40', '50') as never },
    ]);
    // line 1: 110/88*100 = 125.0; line 2: 20/40*100 = 50.0; weighted avg = 87.5
    expect(out.pct?.toFixed(1)).toBe('87.5');
    expect(out.status).toBe('OK');
  });

  it('excludes a no-data line from the average rather than scoring it zero', () => {
    const out = computeWeightedAttainment([
      { metricKey: 'CLEAN_MILLING_YIELD_PCT', actual: 88, target: mkTarget('CLEAN_MILLING_YIELD_PCT', '88', '50') as never },
      { metricKey: 'CONSOLIDATED_GROSS_MARGIN_PCT', actual: null, target: mkTarget('CONSOLIDATED_GROSS_MARGIN_PCT', '40', '50') as never },
    ]);
    expect(out.pct?.toFixed(1)).toBe('100.0');
    expect(out.noData).toBe(1);
  });

  it('returns NO_BASELINE when there is no weight at all', () => {
    const out = computeWeightedAttainment([
      { metricKey: 'CLEAN_MILLING_YIELD_PCT', actual: 88, target: mkTarget('CLEAN_MILLING_YIELD_PCT', '88', '0') as never },
    ]);
    expect(out.pct).toBeNull();
    expect(out.status).toBe('NO_BASELINE');
  });

  it('inverts attainment for a LOWER_IS_BETTER metric', () => {
    // DSO 30 against a target of 45 is 150%.
    expect(attainmentFor(new Decimal(30), new Decimal(45), 'LOWER_IS_BETTER')?.toFixed(1)).toBe('150.0');
    expect(attainmentFor(new Decimal(45), new Decimal(45), 'HIGHER_IS_BETTER')?.toFixed(1)).toBe('100.0');
  });

  it('returns null attainment on a zero target or zero actual (never Infinity)', () => {
    expect(attainmentFor(new Decimal(10), new Decimal(0), 'HIGHER_IS_BETTER')).toBeNull();
    expect(attainmentFor(new Decimal(0), new Decimal(10), 'LOWER_IS_BETTER')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 10. Formatting helpers
// ---------------------------------------------------------------------------

describe('formatting helpers', () => {
  it('formats an implied value in its unit and an em dash on null', () => {
    expect(formatImpliedValue(null, 'PERCENT')).toBe('—');
    expect(formatImpliedValue(new Decimal(40.04), 'PERCENT')).toBe('40.0%');
    expect(formatImpliedValue(new Decimal(88.06), 'MT')).toBe('88.1 MT');
  });
  it('formats attainment or an em dash', () => {
    expect(formatAttainment(null)).toBe('—');
    expect(formatAttainment(new Decimal('87.5'))).toBe('87.5%');
  });
  it('moneyCell renders a plain money string or an em dash', () => {
    expect(moneyCell(null)).toBe('—');
    expect(moneyCell(new Decimal('1234.5'))).toBe('1234.50');
  });
});

// ---------------------------------------------------------------------------
// 11. Budget workbook import parsing
// ---------------------------------------------------------------------------

describe('parseBudgetUploadRows', () => {
  const header = [...BUDGET_TEMPLATE_COLUMNS];

  it('parses a valid row into a budget line candidate', () => {
    const out = parseBudgetUploadRows([header, ['4110', 'Export Sales', 'AGRO_EXPORT', '2026-01', 12500000, 'EVEN_12', 'note']]);
    expect(out.errors).toEqual([]);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]).toMatchObject({ glAccountCode: '4110', fiscalPeriodCode: '2026-01', division: 'AGRO_EXPORT' });
    expect(out.rows[0]!.amountNgn.toFixed(2)).toBe('12500000.00');
  });

  it('reports a bad GL code / period / amount by Excel row number, never dropping silently', () => {
    const out = parseBudgetUploadRows([
      header,
      ['41', 'Export Sales', 'AGRO_EXPORT', '2026-01', 100, '', ''],
      ['4110', 'Export Sales', 'AGRO_EXPORT', '2026/01', 100, '', ''],
      ['4110', 'Export Sales', 'AGRO_EXPORT', '2026-01', 'abc', '', ''],
      ['4120', 'Local Sales', 'AGRO_EXPORT', '2026-02', 200, '', ''],
    ]);
    expect(out.errors).toHaveLength(3);
    expect(out.errors.map((e) => e.excelRow)).toEqual([2, 3, 4]);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.glAccountCode).toBe('4120');
  });

  it('rejects a header missing a required column', () => {
    const out = parseBudgetUploadRows([['GL Account Name', 'Notes'], ['Export', 'x']]);
    expect(out.errors[0]!.message).toMatch(/missing one of/);
    expect(out.rows).toEqual([]);
  });

  it('tolerates a currency symbol and thousands separators in the amount', () => {
    const out = parseBudgetUploadRows([header, ['4110', 'Export', 'AGRO_EXPORT', '2026-01', '₦12,500,000.50', '', '']]);
    expect(out.errors).toEqual([]);
    expect(out.rows[0]!.amountNgn.toFixed(2)).toBe('12500000.50');
  });
});

// ---------------------------------------------------------------------------
// 12. Safeguards in the actions + pages (source assertions)
// ---------------------------------------------------------------------------

describe('server-action safeguards', () => {
  const targetActions = read('src/actions/fpa-targets.ts');
  const budgetActions = read('src/actions/budgets.ts');

  it('every write takes a FOR UPDATE lock inside a transaction', () => {
    expect(targetActions).toContain('FOR UPDATE');
    expect(budgetActions).toContain('FOR UPDATE');
    expect(targetActions).toContain('$transaction');
    expect(budgetActions).toContain('$transaction');
  });

  it('maker-checker forbids the creator from approving their own plan/budget', () => {
    expect(targetActions).toContain('DUAL_CONTROL');
    expect(targetActions).toContain('created_by_id === actor.userId');
    expect(budgetActions).toContain('DUAL_CONTROL');
    expect(budgetActions).toContain('created_by_id === actor.userId');
  });

  it('every write writes an audit row and revalidates the dashboards', () => {
    expect(targetActions).toContain('recordAuditLog');
    expect(budgetActions).toContain('recordAuditLog');
    expect(targetActions).toContain("'/', '/dashboard', '/dashboard/executive'");
    expect(budgetActions).toContain("'/accounting/budgets', '/accounting/reports'");
  });

  it('reference allocation uses the TGT- prefix (target plans) and a VIR allocator (virements)', () => {
    expect(targetActions).toContain("prefix: 'TGT'");
    expect(budgetActions).toContain("prefix: 'BDG'");
    expect(budgetActions).toContain('allocateVirementRef');
    expect(budgetActions).toContain('VIR-');
  });

  it('the ACCOUNTANT cannot approve a budget or activate a plan (accounting.approve gate)', () => {
    expect(targetActions).toMatch(/assertApproverRole[\s\S]{0,400}accounting\.approve/);
    expect(budgetActions).toMatch(/assertBudgetApproverRole[\s\S]{0,400}accounting\.approve/);
  });

  it('there are zero TODO / FIXME stubs in the new FP&A modules', () => {
    for (const rel of [
      'src/services/fpa/executive-target-engine.ts',
      'src/services/fpa/enterprise-budget-engine.ts',
      'src/services/fpa/pre-spend.ts',
      'src/actions/fpa-targets.ts',
      'src/actions/budgets.ts',
      'src/components/fpa/ExecutiveTargetsWorkbench.tsx',
      'src/components/fpa/BudgetWorkbench.tsx',
      'src/app/(dashboard)/dashboard/executive/targets/page.tsx',
      'src/app/(dashboard)/accounting/budgets/page.tsx',
      'src/app/(dashboard)/accounting/budgets/[id]/page.tsx',
    ]) {
      const src = read(rel);
      expect(src, `${rel} has a TODO`).not.toMatch(/\/\/\s*TODO|\/\/\s*FIXME/i);
    }
  });
});

describe('route + navigation wiring', () => {
  it('the target workbench is finance-only and reachable from the executive nav', () => {
    const routeAccess = read('src/lib/route-access.ts');
    expect(routeAccess).toContain("'/dashboard/executive/targets'");
    const nav = read('src/lib/nav.ts');
    expect(nav).toContain("href: '/dashboard/executive/targets'");
  });

  it('both PDF routes exist and are gated to the right roles', () => {
    const mandate = read('src/app/api/pdf/executive-targets-mandate-pdf/route.tsx');
    expect(mandate).toContain("user.role !== 'DIRECTOR' && user.role !== 'CFO'");
    const pack = read('src/app/api/pdf/enterprise-budget-variance-pack-pdf/route.tsx');
    expect(pack).toContain("user.role !== 'ACCOUNTANT'");
    // Both sit under /api/pdf so they inherit the frame-ancestors 'self' rule.
    expect(mandate).toContain("from '@/lib/pdf/executive-targets-mandate'");
    expect(pack).toContain("from '@/lib/pdf/enterprise-budget-variance-pack'");
  });

  it('the analytics loader routes through the governing target engine (no hardcoded fallback)', () => {
    const analytics = read('src/services/analytics/cfo-executive-analytics.ts');
    expect(analytics).toContain('loadGoverningTargets(');
    expect(analytics).toContain('loadBudgetSummary');
    expect(analytics).not.toContain("target: '88'"); // the old brand of hardcoded fallback
    const engine = read('src/services/analytics/board-targets-engine.ts');
    expect(engine).toContain('export async function loadGoverningTargets');
    expect(engine).toContain("import('@/services/fpa/executive-target-engine')");
  });

  it('the budget workbench + hub link each other and the PDF/export routes', () => {
    const hub = read('src/app/(dashboard)/accounting/budgets/page.tsx');
    expect(hub).toContain('/accounting/budgets/${b.id}');
    const workbench = read('src/app/(dashboard)/accounting/budgets/[id]/page.tsx');
    expect(workbench).toContain('enterprise-budget-variance-pack-pdf');
    expect(workbench).toContain('/api/accounting/budgets/template');
  });

  it('the xlsx template + formula-safe export routes exist', () => {
    const tpl = read('src/app/api/accounting/budgets/template/route.ts');
    expect(tpl).toContain('BUDGET_TEMPLATE_COLUMNS');
    expect(tpl).toContain('buildXlsx');
    const exp = read('src/app/api/accounting/budgets/export/route.ts');
    expect(exp).toContain('safeText');
    expect(exp).toContain('toCsv');
    expect(exp).toContain('buildXlsx');
  });
});

// ---------------------------------------------------------------------------
// 13. Pre-spend budget guard — wired into every approval queue
// ---------------------------------------------------------------------------

describe('pre-spend budget guard wiring', () => {
  const expensesPage = read('src/app/(dashboard)/finance/expenses/page.tsx');
  const payablesPage = read('src/app/(dashboard)/accounting/payables/page.tsx');
  const farmBody = read('src/components/farm/FarmHouseBody.tsx');
  const recruitmentPage = read('src/app/(dashboard)/hr/recruitment/page.tsx');
  const financeActions = read('src/actions/finance.ts');
  const apService = read('src/services/accounting/ap-service.ts');
  const hrMutations = read('src/services/hr/hr-mutations.ts');
  const preSpend = read('src/services/fpa/pre-spend.ts');

  it('the shared pre-spend module loads the ACTIVE_APPROVED budget and the ledger actuals', () => {
    expect(preSpend).toContain("status: 'ACTIVE_APPROVED'");
    expect(preSpend).toContain('journal_lines');
    expect(preSpend).toContain('budgetAmountNgn');
    expect(preSpend).toContain('revisedAmountNgn');
    // Legacy rows: a zero revised falls back to the original.
    expect(preSpend).toMatch(/revised\.isZero\(\) && !original\.isZero\(\)/);
    // A missing budget maps to a NO_BUDGET guard result, never a crash.
    expect(preSpend).toContain('evaluatePreSpendBudgetGuard');
  });

  it('all four pre-spend queues annotate their pending rows', () => {
    for (const src of [expensesPage, payablesPage, farmBody, recruitmentPage]) {
      expect(src).toContain("from '@/services/fpa/pre-spend'");
    }
    expect(expensesPage).toContain('loadGuardContext');
    expect(expensesPage).toContain('budgetGuard');
    expect(payablesPage).toContain('billGuards');
    expect(farmBody).toContain('farmGuards');
    expect(recruitmentPage).toContain('GuardPill');
  });

  it('the expense approval writes a budget override log and is blocked inside its transaction', () => {
    expect(financeActions).toContain('budgetOverrideLog.create');
    expect(financeActions).toContain("sourceType: 'EXPENSE_APPROVAL'");
    expect(financeActions).toContain('if (!guard.allow)');
    // The guard honours only a CFO/DIRECTOR override checkbox.
    expect(financeActions).toMatch(/cfoOverrideGranted = cfoOverrideRequested && \(session\.role === 'CFO' \|\| session\.role === 'DIRECTOR'\)/);
    // It runs inside the same $transaction as the status change and audit.
    const txBlock = financeActions.slice(financeActions.indexOf('export async function decideExpenseAction'), financeActions.indexOf('export async function createTicketAction'));
    expect(txBlock).toContain('$transaction');
    expect(txBlock).toContain('evaluatePreSpendBudgetGuard');
    expect(txBlock).toContain('budgetHeader.findFirst');
  });

  it('vendor bill approval logs a guard verdict per line and aborts a blocked post', () => {
    expect(apService).toContain("sourceType: 'VENDOR_BILL_APPROVAL'");
    expect(apService).toContain('budgetOverrideLog.create');
    expect(apService).toContain("BUDGET_GUARD_BLOCKED");
    expect(apService).toMatch(/if \(!guard\.allow\) \{\s*throw new PostingError\('BUDGET_GUARD_BLOCKED'/);
  });

  it('requisition approval reserves the annual budgeted salary against GL 6110', () => {
    expect(hrMutations).toContain("sourceType: 'JOB_REQUISITION_APPROVAL'");
    expect(hrMutations).toContain("accountCode: '6110'");
    // headcount × salary is the commitment.
    expect(hrMutations).toMatch(/toDecimal\(req\.budgetedSalaryNgn\)\.times\(req\.headcount\)/);
    expect(hrMutations).toContain('BUDGET_GUARD_BLOCKED');
  });

  it('the expense queue client gates a blocked approval through a CFO override prompt', () => {
    const tabs = read('src/components/forms/ExpenseTabs.tsx');
    expect(tabs).toContain('guardBlocked');
    expect(tabs).toContain("fd.set('budgetOverride', 'YES')");
    // A strict hard cap is refused client-side rather than bouncing off the server.
    expect(tabs).toMatch(/!guardRequiresOverride[\s\S]{0,120}blocked by the budget hard cap/);
  });

  it('a guard failure cannot break a queue page (each caller is try/caught or .catch-ed)', () => {
    expect(expensesPage).toContain('.catch(() => null)');
    expect(payablesPage).toMatch(/catch \{[\s\S]{0,160}guard failure|try \{[\s\S]{0,400}catch \{/);
    expect(farmBody).toMatch(/try \{[\s\S]{0,600}catch \{/);
  });
});

// ---------------------------------------------------------------------------
// 14. Budget workbook upload route + read-only ACCOUNTANT target access
// ---------------------------------------------------------------------------

describe('budget workbook upload + target read-only access', () => {
  const route = read('src/app/api/accounting/budgets/import/route.ts');
  const widget = read('src/components/fpa/BudgetWorkbookUpload.tsx');
  const workbenchPage = read('src/app/(dashboard)/accounting/budgets/[id]/page.tsx');
  const routeAccess = read('src/lib/route-access.ts');
  const targetsPage = read('src/app/(dashboard)/dashboard/executive/targets/page.tsx');
  const targetsClient = read('src/components/fpa/ExecutiveTargetsWorkbench.tsx');

  it('the import route is role-gated, size-bounded and supports a dry run', () => {
    expect(route).toContain("new Set(['DIRECTOR', 'CFO', 'ACCOUNTANT'])");
    expect(route).toContain('dryRun');
    expect(route).toContain('parseBudgetUploadRows');
    expect(route).toContain('importBudgetWorkbookAction');
    expect(route).toContain('request.formData()');
  });

  it('the upload widget validates before importing and links the template', () => {
    expect(widget).toContain('dryRun=1');
    expect(widget).toContain('/api/accounting/budgets/template');
    expect(widget).toContain("toast({ message: 'Budget imported'");
  });

  it('the workbench shows the uploader only for a DRAFT or REJECTED budget', () => {
    expect(workbenchPage).toContain('BudgetWorkbookUpload');
    expect(workbenchPage).toMatch(/header\.status === 'DRAFT' \|\| header\.status === 'REJECTED'/);
  });

  it('an ACCOUNTANT opens the target workbench read-only', () => {
    expect(routeAccess).toMatch(/pathname === '\/dashboard\/executive\/targets' && role === 'ACCOUNTANT'\) return true/);
    expect(targetsPage).toContain('requireAccountingOrRedirect');
    expect(targetsPage).toContain('canEdit');
    expect(targetsClient).toContain('canEdit');
    // Editing needs BOTH a DRAFT plan and a DIRECTOR/CFO session.
    expect(targetsClient).toMatch(/const editable = isDraft && !!selected && canEdit/);
    expect(targetsClient).toMatch(/\{isDraft && canEdit && \(/);
    // Activation stays gated on accounting.approve.
    expect(targetsPage).toContain("sessionCan(session, 'accounting.approve')");
  });
});
