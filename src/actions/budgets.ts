'use server';

/**
 * ============================================================================
 *  ENTERPRISE BUDGET & VARIANCE — SERVER ACTIONS
 *  ---------------------------------------------------------------------------
 *  The write path behind /accounting/budgets and /accounting/budgets/[id]:
 *
 *    · DIRECTOR / CFO — approve, reject, lock, approve a virement, grant a
 *      pre-spend override, create a reforecast.
 *    · ACCOUNTANT — FP&A preparation: draft budgets, compile drivers, spread
 *      an annual budget, prefill from prior-year actuals, upload an .xlsx
 *      budget workbook, REQUEST a virement (never approve one).
 *    · HOD / FARM_MANAGER / HR_MANAGER — read-only (no action admits them).
 *    · OPERATIONS_STAFF — refused everywhere.
 *
 *  Maker-checker: an ACCOUNTANT's virement request must be approved by a
 *  Director/CFO who did not request it; a budget drafted by a CFO cannot be
 *  approved by that same CFO. Every write takes a `SELECT … FOR UPDATE` on the
 *  affected rows inside the transaction and writes an `audit_logs` row.
 *
 *  Reference allocation inside the transaction:
 *    · `BDG-YYYY-XX` via `allocateRef` (budget headers);
 *    · `VIR-YYMM-XXX` via a dedicated advisory-locked allocator (virements).
 * ============================================================================
 */

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { db } from '@/lib/db';
import { requireActionSession } from '@/lib/session';
import { recordAuditLog } from '@/services/audit-service';
import { Decimal, toDecimal } from '@/lib/money';
import { allocateRef } from '@/lib/ref-sequence';
import {
  compileOperationalDriversToBudgetLines,
  computeComprehensiveBudgetVariance,
  evaluatePreSpendBudgetGuard,
  parseBudgetUploadRows,
  prefillBudgetFromPriorYearActuals,
  spreadAnnualAccountBudget,
  type BudgetUploadRow,
  type EnforcementMode,
  type PreSpendGuardResult,
  type SpreadMethod,
} from '@/services/fpa/enterprise-budget-engine';
import { readXlsx } from '@/lib/xlsx-reader';
import type { BusinessDivision } from '@/generated/prisma/enums';

export interface BudgetActionState {
  ok?: boolean;
  error?: string;
  message?: string;
  fieldErrors?: Record<string, string>;
  budgetHeaderId?: string;
  budgetCode?: string;
  virementId?: string;
  virementRef?: string;
  guard?: PreSpendGuardResult;
}

const AUDIT_BUDGET = 'BUDGET_HEADER';
const AUDIT_VIREMENT = 'BUDGET_VIREMENT';
const AUDIT_OVERRIDE = 'BUDGET_OVERRIDE';

class BudgetWriteError extends Error {
  constructor(message: string, readonly field?: string) {
    super(message);
  }
}

function revalidateBudgets(budgetHeaderId?: string): void {
  const paths = ['/accounting/budgets', '/accounting/reports', '/accounting', '/dashboard/executive', '/'];
  if (budgetHeaderId) paths.push(`/accounting/budgets/${budgetHeaderId}`);
  for (const p of paths) revalidatePath(p);
}

const DRAFT_ROLES = new Set(['DIRECTOR', 'CFO', 'ACCOUNTANT'] as const);
const APPROVER_ROLES = new Set(['DIRECTOR', 'CFO'] as const);

async function assertBudgetDraftRole(permission: 'accounting.capture' = 'accounting.capture'): Promise<{ userId: string; role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' }> {
  const session = await requireActionSession(permission);
  if (!DRAFT_ROLES.has(session.role as 'DIRECTOR' | 'CFO' | 'ACCOUNTANT')) {
    throw new BudgetWriteError('Only the Director, CFO or Accountant may prepare budgets.');
  }
  return { userId: session.userId, role: session.role as 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' };
}

async function assertBudgetApproverRole(): Promise<{ userId: string; role: 'DIRECTOR' | 'CFO' }> {
  const session = await requireActionSession('accounting.approve');
  if (!APPROVER_ROLES.has(session.role as 'DIRECTOR' | 'CFO')) {
    throw new BudgetWriteError('Only the Director or CFO may approve, lock or reforecast a budget.');
  }
  return { userId: session.userId, role: session.role as 'DIRECTOR' | 'CFO' };
}

function divisionOf(value: unknown): BusinessDivision {
  const v = String(value ?? '').toUpperCase();
  if (v === 'AGRO_EXPORT' || v === 'POULTRY_FARM' || v === 'CORPORATE_HQ') return v as BusinessDivision;
  return 'CORPORATE_HQ';
}

// ---------------------------------------------------------------------------
//  Create a budget header (enterprise path; BDG-YYYY-XX reference)
// ---------------------------------------------------------------------------

const createBudgetSchema = z.object({
  name: z.string().trim().min(3, 'Give the budget a name.').max(160),
  fiscalYear: z.coerce.number().int().min(2000).max(2100),
  divisionScope: z.enum(['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ']).nullable().optional(),
  versionType: z.enum(['BASELINE', 'REFORECAST', 'ROLLING', 'SUPPLEMENTARY']).optional(),
  planningFxRateUsdNgn: z.string().trim().optional(),
  inflationEscalationPct: z.string().trim().optional(),
  enforcementMode: z.enum(['ADVISORY_WARNING', 'SOFT_BLOCK_REQUIRES_CFO_OVERRIDE', 'STRICT_HARD_CAP']).optional(),
  watchUtilizationPct: z.string().trim().optional(),
  notes: z.string().trim().max(4000).optional().nullable(),
});

export interface CreateEnterpriseBudgetInput {
  name: string;
  fiscalYear: number;
  divisionScope?: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ' | null;
  versionType?: 'BASELINE' | 'REFORECAST' | 'ROLLING' | 'SUPPLEMENTARY';
  planningFxRateUsdNgn?: string;
  inflationEscalationPct?: string;
  enforcementMode?: EnforcementMode;
  watchUtilizationPct?: string;
  notes?: string | null;
}

/** Create a DRAFT enterprise budget header. Reference `BDG-YYYY-XX`. */
export async function createEnterpriseBudgetAction(input: CreateEnterpriseBudgetInput): Promise<BudgetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' };
  try {
    actor = await assertBudgetDraftRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Not authorised to create a budget.' };
  }
  const parsed = createBudgetSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid budget input.' };
  const data = parsed.data;

  const fx = data.planningFxRateUsdNgn ? toDecimal(data.planningFxRateUsdNgn) : Decimal(1);
  if (fx.lte(0)) return { error: 'The planning FX rate must be greater than zero.' };
  const inflation = data.inflationEscalationPct ? toDecimal(data.inflationEscalationPct) : Decimal(0);
  const watchPct = data.watchUtilizationPct ? toDecimal(data.watchUtilizationPct) : Decimal(85);
  if (watchPct.lt(0) || watchPct.gt(200)) return { error: 'The watch utilisation threshold must be between 0 and 200%.' };

  try {
    const result = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, 'fpa:budget-code');
      const budgetCode = await allocateRef(tx, { prefix: 'BDG', table: 'budget_headers', column: 'budget_code', width: 2, year: data.fiscalYear });
      const header = await tx.budgetHeader.create({
        data: {
          budgetCode,
          name: data.name,
          fiscalYear: data.fiscalYear,
          divisionScope: data.divisionScope ?? null,
          status: 'DRAFT',
          notes: data.notes || null,
          createdById: actor.userId,
          versionType: data.versionType ?? 'BASELINE',
          planningFxRateUsdNgn: fx,
          inflationEscalationPct: inflation,
          enforcementMode: data.enforcementMode ?? 'ADVISORY_WARNING',
          watchUtilizationPct: watchPct,
          revisionNo: 1,
        },
      });
      await recordAuditLog(tx, {
        actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_BUDGET, entityId: header.id,
        action: 'CREATE', after: { budgetCode, name: data.name, fiscalYear: data.fiscalYear, versionType: header.versionType },
      });
      return { budgetHeaderId: header.id, budgetCode };
    });
    revalidateBudgets(result.budgetHeaderId);
    return { ok: true, message: `Budget ${result.budgetCode} drafted.`, ...result };
  } catch (error) {
    console.error('[budgets] create failed', error);
    return { error: 'The budget could not be created. No changes were committed.' };
  }
}

// ---------------------------------------------------------------------------
//  Spread an annual amount across the 12 fiscal periods of a header
// ---------------------------------------------------------------------------

const spreadSchema = z.object({
  budgetHeaderId: z.string().uuid(),
  glAccountId: z.string().uuid(),
  division: z.enum(['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ']),
  annualAmountNgn: z.string().trim().regex(/^-?\d{1,15}(\.\d{1,2})?$/, 'Enter an amount in naira.'),
  method: z.enum(['EVEN_12', 'GUM_SEASONAL_CURVE', 'PRIOR_YEAR_ACTUALS', 'MANUAL', 'DRIVER_BASED', 'FRONT_LOADED', 'BACK_LOADED']),
});

/**
 * Write the 12 monthly `budget_lines` for one account/division from an annual
 * amount, spread by the chosen method. The final month carries the kobo plug
 * so the 12 rows sum to the annual to the kobo (engine invariant).
 */
export async function spreadAnnualAccountBudgetAction(input: z.infer<typeof spreadSchema>): Promise<BudgetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' };
  try {
    actor = await assertBudgetDraftRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Not authorised to edit a budget.' };
  }
  const parsed = spreadSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid spread input.' };
  const request = parsed.data;

  const spread = spreadAnnualAccountBudget(request.annualAmountNgn, request.method as SpreadMethod);
  if (!spread.total.eq(toDecimal(request.annualAmountNgn).toDecimalPlaces(2, Decimal.ROUND_HALF_UP))) {
    return { error: 'Internal spread check failed — the 12 months do not sum to the annual amount.' };
  }

  try {
    await db.$transaction(async (tx) => {
      const headerLock = await tx.$queryRawUnsafe<Array<{ id: string; status: string; fiscal_year: number }>>(
        `SELECT id, status, fiscal_year FROM public.budget_headers WHERE id = $1::uuid FOR UPDATE`,
        request.budgetHeaderId,
      );
      const header = headerLock[0];
      if (!header) throw new BudgetWriteError('That budget no longer exists.');
      if (header.status !== 'DRAFT' && header.status !== 'REJECTED') {
        throw new BudgetWriteError(`Budget is ${header.status} — spread only edits a DRAFT budget.`);
      }

      const periods = await tx.fiscalPeriod.findMany({ where: { fiscalYear: header.fiscal_year }, orderBy: { periodCode: 'asc' }, select: { id: true, periodCode: true } });
      if (periods.length !== 12) throw new BudgetWriteError(`Fiscal year ${header.fiscal_year} does not have 12 fiscal periods configured.`);

      for (let i = 0; i < 12; i += 1) {
        const period = periods[i]!;
        const amount = spread.months[i]!;
        const existing = await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id FROM public.budget_lines
            WHERE budget_header_id = $1::uuid AND gl_account_id = $2::uuid AND division = $3::"BusinessDivision" AND fiscal_period_id = $4::uuid
            FOR UPDATE`,
          header.id, request.glAccountId, request.division, period.id,
        );
        if (existing[0]) {
          await tx.budgetLine.update({
            where: { id: existing[0].id },
            data: { budgetAmountNgn: amount.toFixed(2), virementNetNgn: 0, revisedAmountNgn: amount.toFixed(2), spreadMethod: request.method },
          });
        } else {
          await tx.budgetLine.create({
            data: {
              budgetHeaderId: header.id,
              glAccountId: request.glAccountId,
              division: request.division,
              fiscalPeriodId: period.id,
              budgetAmountNgn: amount.toFixed(2),
              virementNetNgn: 0,
              revisedAmountNgn: amount.toFixed(2),
              spreadMethod: request.method,
            },
          });
        }
      }
      await tx.budgetHeader.update({ where: { id: header.id }, data: { revisionNo: { increment: 1 } } });
      await recordAuditLog(tx, {
        actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_BUDGET, entityId: header.id,
        action: 'SPREAD', after: { glAccountId: request.glAccountId, division: request.division, annual: request.annualAmountNgn, method: request.method, plug: spread.plug.toFixed(2) },
      });
    });
    revalidateBudgets(request.budgetHeaderId);
    return { ok: true, message: `Spread ₦${toDecimal(request.annualAmountNgn).toFixed(2)} across 12 months (${request.method}); final-month plug ₦${spread.plug.toFixed(2)}.` };
  } catch (error) {
    if (error instanceof BudgetWriteError) return { error: error.message };
    console.error('[budgets] spread failed', error);
    return { error: 'The annual budget could not be spread. No changes were committed.' };
  }
}

// ---------------------------------------------------------------------------
//  Compile operational drivers → budget lines
// ---------------------------------------------------------------------------

const driverSchema = z.object({
  driverKey: z.string().trim().min(3).max(64),
  driverQuantity: z.string().trim(),
  rateNgn: z.string().trim(),
  division: z.enum(['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ']),
  glAccountCode: z.string().trim().max(20).optional().nullable(),
  glAccountId: z.union([z.literal(''), z.string().uuid()]).optional().nullable(),
});

const compileSchema = z.object({
  budgetHeaderId: z.string().uuid(),
  drivers: z.array(driverSchema).min(1, 'Add at least one driver.'),
  spreadMethod: z.enum(['EVEN_12', 'GUM_SEASONAL_CURVE', 'PRIOR_YEAR_ACTUALS', 'MANUAL', 'DRIVER_BASED', 'FRONT_LOADED', 'BACK_LOADED']).optional(),
});

export interface CompileDriversInput {
  budgetHeaderId: string;
  spreadMethod?: SpreadMethod;
  drivers: Array<{
    driverKey: string;
    driverQuantity: string;
    rateNgn: string;
    division: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ';
    glAccountCode?: string | null;
    glAccountId?: string | null;
  }>;
}

/**
 * Compile the operational driver layer into budget lines.
 *
 * The drivers are saved to `budget_operational_drivers` and their compiled
 * value is spread across 12 months onto the derived GL account. An existing
 * (account, division) budget line set is overwritten in place, so compiling a
 * driver is idempotent.
 */
export async function compileOperationalDriversToBudgetLinesAction(input: CompileDriversInput): Promise<BudgetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' };
  try {
    actor = await assertBudgetDraftRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Not authorised to edit a budget.' };
  }
  const parsed = compileSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid driver input.' };
  const request = parsed.data;

  try {
    const result = await db.$transaction(async (tx) => {
      const headerLock = await tx.$queryRawUnsafe<Array<{ id: string; status: string; fiscal_year: number }>>(
        `SELECT id, status, fiscal_year FROM public.budget_headers WHERE id = $1::uuid FOR UPDATE`,
        request.budgetHeaderId,
      );
      const header = headerLock[0];
      if (!header) throw new BudgetWriteError('That budget no longer exists.');
      if (header.status !== 'DRAFT' && header.status !== 'REJECTED') {
        throw new BudgetWriteError(`Budget is ${header.status} — drivers can only be compiled onto a DRAFT budget.`);
      }

      //  Upsert the driver layer.
      for (const d of request.drivers) {
        const division = d.division;
        const existing = await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id FROM public.budget_operational_drivers
            WHERE budget_header_id = $1::uuid AND driver_key = $2 AND division = $3::"BusinessDivision"
            FOR UPDATE`,
          header.id, d.driverKey, division,
        );
        const values = {
          label: d.driverKey.replace(/_/g, ' '),
          unit: 'unit',
          driverQuantity: toDecimal(d.driverQuantity).toFixed(4),
          rateNgn: toDecimal(d.rateNgn).toFixed(4),
          glAccountCode: d.glAccountCode || null,
          glAccountId: d.glAccountId || null,
        };
        if (existing[0]) {
          await tx.budgetOperationalDriver.update({ where: { id: existing[0].id }, data: values });
        } else {
          await tx.budgetOperationalDriver.create({
            data: { budgetHeaderId: header.id, driverKey: d.driverKey, division, ...values },
          });
        }
      }

      //  Compile and write the derived lines.
      const compiled = compileOperationalDriversToBudgetLines(
        request.drivers.map((d) => ({ driverKey: d.driverKey, driverQuantity: d.driverQuantity, rateNgn: d.rateNgn, division: d.division, glAccountCode: d.glAccountCode ?? null })),
      );
      const periods = await tx.fiscalPeriod.findMany({ where: { fiscalYear: header.fiscal_year }, orderBy: { periodCode: 'asc' }, select: { id: true } });
      if (periods.length !== 12) throw new BudgetWriteError(`Fiscal year ${header.fiscal_year} does not have 12 fiscal periods configured.`);

      let linesWritten = 0;
      for (const line of compiled) {
        const gl = await tx.glAccount.findUnique({ where: { accountCode: line.glAccountCode }, select: { id: true } });
        if (!gl) throw new BudgetWriteError(`GL account ${line.glAccountCode} does not exist in the chart of accounts.`);
        const spread = spreadAnnualAccountBudget(line.annualAmountNgn, (request.spreadMethod ?? 'EVEN_12') as SpreadMethod);
        for (let i = 0; i < 12; i += 1) {
          const period = periods[i]!;
          const amount = spread.months[i]!;
          const existingLine = await tx.$queryRawUnsafe<Array<{ id: string }>>(
            `SELECT id FROM public.budget_lines
              WHERE budget_header_id = $1::uuid AND gl_account_id = $2::uuid AND division = $3::"BusinessDivision" AND fiscal_period_id = $4::uuid
              FOR UPDATE`,
            header.id, gl.id, line.division, period.id,
          );
          if (existingLine[0]) {
            await tx.budgetLine.update({
              where: { id: existingLine[0].id },
              data: { budgetAmountNgn: amount.toFixed(2), virementNetNgn: 0, revisedAmountNgn: amount.toFixed(2), spreadMethod: request.spreadMethod ?? 'EVEN_12' },
            });
          } else {
            await tx.budgetLine.create({
              data: {
                budgetHeaderId: header.id,
                glAccountId: gl.id,
                division: line.division,
                fiscalPeriodId: period.id,
                budgetAmountNgn: amount.toFixed(2),
                virementNetNgn: 0,
                revisedAmountNgn: amount.toFixed(2),
                spreadMethod: request.spreadMethod ?? 'EVEN_12',
              },
            });
          }
          linesWritten += 1;
        }
      }
      await tx.budgetHeader.update({ where: { id: header.id }, data: { revisionNo: { increment: 1 } } });
      await recordAuditLog(tx, {
        actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_BUDGET, entityId: header.id,
        action: 'COMPILE_DRIVERS', after: { drivers: request.drivers.length, lines: linesWritten },
      });
      return { linesWritten, compiled: compiled.length };
    });

    revalidateBudgets(request.budgetHeaderId);
    return { ok: true, message: `${result.compiled} driver group${result.compiled === 1 ? '' : 's'} compiled into ${result.linesWritten} monthly budget lines.` };
  } catch (error) {
    if (error instanceof BudgetWriteError) return { error: error.message };
    console.error('[budgets] compile failed', error);
    return { error: 'The drivers could not be compiled. No changes were committed.' };
  }
}

// ---------------------------------------------------------------------------
//  Prefill from prior-year actuals
// ---------------------------------------------------------------------------

/**
 * Prefill a DRAFT budget from the prior fiscal year's posted actuals escalated
 * by the header's planning inflation rate.
 *
 * The prior-year actuals are read from `journal_lines` joined to
 * `journal_entries` for the prior year. An empty ledger yields zero prefills —
 * the message says so rather than inventing a number.
 */
export async function prefillBudgetFromPriorYearActualsAction(budgetHeaderId: string): Promise<BudgetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' };
  try {
    actor = await assertBudgetDraftRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Not authorised to edit a budget.' };
  }
  if (!budgetHeaderId) return { error: 'Choose a budget.' };

  try {
    const outcome = await db.$transaction(async (tx) => {
      const headerLock = await tx.$queryRawUnsafe<Array<{ id: string; status: string; fiscal_year: number; inflation_escalation_pct: string }>>(
        `SELECT id, status, fiscal_year, inflation_escalation_pct FROM public.budget_headers WHERE id = $1::uuid FOR UPDATE`,
        budgetHeaderId,
      );
      const header = headerLock[0];
      if (!header) throw new BudgetWriteError('That budget no longer exists.');
      if (header.status !== 'DRAFT' && header.status !== 'REJECTED') {
        throw new BudgetWriteError(`Budget is ${header.status} — prefill only edits a DRAFT budget.`);
      }

      const priorYear = header.fiscal_year - 1;
      const rows = await tx.$queryRawUnsafe<Array<{ gl_account_id: string; account_code: string; division: string; amount: string }>>(
        `SELECT jl.gl_account_id::text AS gl_account_id, ga.account_code::text AS account_code, jl.division::text AS division,
                COALESCE(SUM(CASE WHEN ga.account_type = 'REVENUE' THEN jl.credit_ngn - jl.debit_ngn ELSE jl.debit_ngn - jl.credit_ngn END), 0)::text AS amount
           FROM public.journal_lines jl
           JOIN public.journal_entries je ON je.id = jl.journal_entry_id
           JOIN public.gl_accounts ga ON ga.id = jl.gl_account_id
          WHERE EXTRACT(YEAR FROM je.entry_date)::int = $1
          GROUP BY jl.gl_account_id, ga.account_code, jl.division`,
        priorYear,
      );

      const prefill = prefillBudgetFromPriorYearActuals(
        rows.map((r) => ({
          glAccountId: r.gl_account_id,
          glAccountCode: r.account_code,
          division: divisionOf(r.division),
          priorYearActualNgn: r.amount,
        })),
        header.inflation_escalation_pct,
      );
      if (prefill.length === 0) {
        return { prefilled: 0, priorYear };
      }

      const periods = await tx.fiscalPeriod.findMany({ where: { fiscalYear: header.fiscal_year }, orderBy: { periodCode: 'asc' }, select: { id: true } });
      if (periods.length !== 12) throw new BudgetWriteError(`Fiscal year ${header.fiscal_year} does not have 12 fiscal periods configured.`);

      let prefilled = 0;
      for (const line of prefill) {
        const spread = spreadAnnualAccountBudget(line.proposedAnnualNgn, 'EVEN_12');
        for (let i = 0; i < 12; i += 1) {
          const period = periods[i]!;
          const amount = spread.months[i]!;
          const existing = await tx.$queryRawUnsafe<Array<{ id: string }>>(
            `SELECT id FROM public.budget_lines
              WHERE budget_header_id = $1::uuid AND gl_account_id = $2::uuid AND division = $3::"BusinessDivision" AND fiscal_period_id = $4::uuid
              FOR UPDATE`,
            header.id, line.glAccountId, line.division, period.id,
          );
          if (existing[0]) {
            await tx.budgetLine.update({
              where: { id: existing[0].id },
              data: { budgetAmountNgn: amount.toFixed(2), virementNetNgn: 0, revisedAmountNgn: amount.toFixed(2) },
            });
          } else {
            await tx.budgetLine.create({
              data: {
                budgetHeaderId: header.id,
                glAccountId: line.glAccountId,
                division: line.division,
                fiscalPeriodId: period.id,
                budgetAmountNgn: amount.toFixed(2),
                virementNetNgn: 0,
                revisedAmountNgn: amount.toFixed(2),
                notes: `Prefilled from FY${priorYear} actual ${line.priorYearActualNgn.toFixed(2)} + ${line.inflationEscalationPct.toFixed(1)}%`,
              },
            });
          }
        }
        prefilled += 1;
      }
      await tx.budgetHeader.update({ where: { id: header.id }, data: { revisionNo: { increment: 1 } } });
      await recordAuditLog(tx, {
        actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_BUDGET, entityId: header.id,
        action: 'PREFILL_PRIOR_YEAR', after: { priorYear, accounts: prefilled },
      });
      return { prefilled, priorYear };
    });

    revalidateBudgets(budgetHeaderId);
    return {
      ok: true,
      message: outcome.prefilled === 0
        ? `No prior-year actuals for FY${outcome.priorYear} — nothing was prefilled.`
        : `Prefilled ${outcome.prefilled} account${outcome.prefilled === 1 ? '' : 's'} from FY${outcome.priorYear} actuals.`,
    };
  } catch (error) {
    if (error instanceof BudgetWriteError) return { error: error.message };
    console.error('[budgets] prefill failed', error);
    return { error: 'The prefill failed. No changes were committed.' };
  }
}

// ---------------------------------------------------------------------------
//  Create a reforecast from the active budget
// ---------------------------------------------------------------------------

/**
 * Create a REFORECAST copy of the active baseline budget for a fiscal year.
 * The new reforecast is a DRAFT that points back at the baseline through
 * `parentBaselineBudgetId`; the baseline is left untouched until the
 * reforecast is approved (which supersedes it).
 */
export async function createReforecastFromActiveBudgetAction(baselineBudgetHeaderId: string): Promise<BudgetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' };
  try {
    actor = await assertBudgetApproverRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Only the Director or CFO may create a reforecast.' };
  }
  if (!baselineBudgetHeaderId) return { error: 'Choose a baseline budget.' };

  try {
    const result = await db.$transaction(async (tx) => {
      const locked = await tx.$queryRawUnsafe<Array<{ id: string; budget_code: string; status: string; fiscal_year: number; division_scope: string | null; planning_fx_rate_usd_ngn: string; inflation_escalation_pct: string; enforcement_mode: string; watch_utilization_pct: string }>>(
        `SELECT id, budget_code, status, fiscal_year, division_scope::text AS division_scope,
                planning_fx_rate_usd_ngn::text, inflation_escalation_pct::text, enforcement_mode, watch_utilization_pct::text
           FROM public.budget_headers WHERE id = $1::uuid FOR UPDATE`,
        baselineBudgetHeaderId,
      );
      const baseline = locked[0];
      if (!baseline) throw new BudgetWriteError('That baseline budget no longer exists.');
      if (baseline.status !== 'ACTIVE_APPROVED') {
        throw new BudgetWriteError(`Budget ${baseline.budget_code} is ${baseline.status}; only an ACTIVE_APPROVED budget can be reforecast.`);
      }

      const budgetCode = await allocateRef(tx, { prefix: 'BDG', table: 'budget_headers', column: 'budget_code', width: 2, year: baseline.fiscal_year });
      const draft = await tx.budgetHeader.create({
        data: {
          budgetCode,
          name: `Reforecast of ${baseline.budget_code}`,
          fiscalYear: baseline.fiscal_year,
          divisionScope: (baseline.division_scope ?? null) as BusinessDivision | null,
          status: 'DRAFT',
          createdById: actor.userId,
          versionType: 'REFORECAST',
          parentBaselineBudgetId: baseline.id,
          planningFxRateUsdNgn: baseline.planning_fx_rate_usd_ngn,
          inflationEscalationPct: baseline.inflation_escalation_pct,
          enforcementMode: baseline.enforcement_mode,
          watchUtilizationPct: baseline.watch_utilization_pct,
          revisionNo: 1,
        },
      });

      const baseLines = await tx.budgetLine.findMany({ where: { budgetHeaderId: baseline.id } });
      if (baseLines.length > 0) {
        await tx.budgetLine.createMany({
          data: baseLines.map((l) => ({
            budgetHeaderId: draft.id,
            glAccountId: l.glAccountId,
            division: l.division,
            fiscalPeriodId: l.fiscalPeriodId,
            budgetAmountNgn: l.revisedAmountNgn.isZero() && !l.budgetAmountNgn.isZero() ? l.budgetAmountNgn : l.revisedAmountNgn,
            virementNetNgn: toDecimal(0),
            revisedAmountNgn: l.revisedAmountNgn.isZero() && !l.budgetAmountNgn.isZero() ? l.budgetAmountNgn : l.revisedAmountNgn,
            spreadMethod: l.spreadMethod,
            notes: l.notes,
          })),
        });
      }

      await recordAuditLog(tx, {
        actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_BUDGET, entityId: draft.id,
        action: 'CREATE_REFORECAST', after: { budgetCode, parent: baseline.budget_code, lines: baseLines.length },
      });
      return { budgetHeaderId: draft.id, budgetCode, lines: baseLines.length };
    });

    revalidateBudgets(result.budgetHeaderId);
    return { ok: true, message: `Reforecast ${result.budgetCode} drafted from the baseline (${result.lines} line${result.lines === 1 ? '' : 's'} copied).`, ...result };
  } catch (error) {
    if (error instanceof BudgetWriteError) return { error: error.message };
    console.error('[budgets] reforecast failed', error);
    return { error: 'The reforecast could not be created. No changes were committed.' };
  }
}

// ---------------------------------------------------------------------------
//  Lifecycle — submit / approve / reject / lock
// ---------------------------------------------------------------------------

/** Submit a DRAFT budget for approval (DRAFT → PENDING_APPROVAL). */
export async function submitBudgetForApprovalAction(budgetHeaderId: string): Promise<BudgetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' };
  try {
    actor = await assertBudgetDraftRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Not authorised to submit a budget.' };
  }
  try {
    await db.$transaction(async (tx) => {
      const locked = await tx.$queryRawUnsafe<Array<{ id: string; status: string; budget_code: string }>>(
        `SELECT id, status, budget_code FROM public.budget_headers WHERE id = $1::uuid FOR UPDATE`, budgetHeaderId);
      const header = locked[0];
      if (!header) throw new BudgetWriteError('That budget no longer exists.');
      if (header.status !== 'DRAFT' && header.status !== 'REJECTED') throw new BudgetWriteError(`Budget ${header.budget_code} is ${header.status}; only a DRAFT can be submitted.`);
      await tx.budgetHeader.update({ where: { id: budgetHeaderId }, data: { status: 'PENDING_APPROVAL', submittedById: actor.userId, submittedAt: new Date() } });
      await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_BUDGET, entityId: budgetHeaderId, action: 'SUBMIT', after: { status: 'PENDING_APPROVAL' } });
    });
    revalidateBudgets(budgetHeaderId);
    return { ok: true, message: 'Budget submitted for approval.' };
  } catch (error) {
    if (error instanceof BudgetWriteError) return { error: error.message };
    console.error('[budgets] submit failed', error);
    return { error: 'The budget could not be submitted. No changes were committed.' };
  }
}

/**
 * Approve a budget (PENDING_APPROVAL or DRAFT → ACTIVE_APPROVED).
 *
 * Director/CFO only; maker-checker (approver ≠ creator). Any sibling
 * ACTIVE_APPROVED budget at the same (fiscal year, division scope) is moved to
 * SUPERSEDED in the same transaction so the partial unique index stays happy.
 */
export async function approveEnterpriseBudgetAction(budgetHeaderId: string): Promise<BudgetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' };
  try {
    actor = await assertBudgetApproverRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Only the Director or CFO may approve a budget.' };
  }
  try {
    const result = await db.$transaction(async (tx) => {
      const locked = await tx.$queryRawUnsafe<Array<{ id: string; status: string; budget_code: string; fiscal_year: number; division_scope: string | null; created_by_id: string }>>(
        `SELECT id, status, budget_code, fiscal_year, division_scope::text AS division_scope, created_by_id
           FROM public.budget_headers WHERE id = $1::uuid FOR UPDATE`, budgetHeaderId);
      const header = locked[0];
      if (!header) throw new BudgetWriteError('That budget no longer exists.');
      if (header.status !== 'DRAFT' && header.status !== 'PENDING_APPROVAL') {
        throw new BudgetWriteError(`Budget ${header.budget_code} is ${header.status}; only a DRAFT or PENDING_APPROVAL budget can be approved.`);
      }
      if (header.created_by_id === actor.userId) {
        throw new BudgetWriteError('DUAL_CONTROL: the budget must be approved by a different user than the one who created it.');
      }

      const siblings = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id FROM public.budget_headers
          WHERE status = 'ACTIVE_APPROVED' AND fiscal_year = $1
            AND COALESCE(division_scope::text, 'GROUP') = COALESCE($2::text, 'GROUP') AND id <> $3::uuid
          FOR UPDATE`,
        header.fiscal_year, header.division_scope, budgetHeaderId,
      );
      for (const s of siblings) {
        await tx.budgetHeader.update({ where: { id: s.id }, data: { status: 'SUPERSEDED' } });
        await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_BUDGET, entityId: s.id, action: 'SUPERSEDE', after: { supersededBy: budgetHeaderId } });
      }

      await tx.budgetHeader.update({
        where: { id: budgetHeaderId },
        data: { status: 'ACTIVE_APPROVED', approvedById: actor.userId, approvedAt: new Date() },
      });
      await recordAuditLog(tx, {
        actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_BUDGET, entityId: budgetHeaderId,
        action: 'APPROVE', after: { budgetCode: header.budget_code, superseded: siblings.map((s) => s.id) },
      });
      return { budgetCode: header.budget_code, superseded: siblings.length };
    });
    revalidateBudgets(budgetHeaderId);
    return { ok: true, message: `Budget ${result.budgetCode} approved${result.superseded > 0 ? ` (${result.superseded} prior active budget superseded)` : ''}.` };
  } catch (error) {
    if (error instanceof BudgetWriteError) return { error: error.message };
    const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined;
    if (code === 'P2002') return { error: 'Another budget is already ACTIVE_APPROVED at this scope. Refresh and retry.' };
    console.error('[budgets] approve failed', error);
    return { error: 'The budget could not be approved. No changes were committed.' };
  }
}

/** Reject a PENDING_APPROVAL budget (→ REJECTED). */
export async function rejectEnterpriseBudgetAction(budgetHeaderId: string, reason: string): Promise<BudgetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' };
  try {
    actor = await assertBudgetApproverRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Only the Director or CFO may reject a budget.' };
  }
  if (!reason || reason.trim().length < 3) return { error: 'Give a reason for the rejection.' };
  try {
    await db.$transaction(async (tx) => {
      const locked = await tx.$queryRawUnsafe<Array<{ id: string; status: string; budget_code: string }>>(
        `SELECT id, status, budget_code FROM public.budget_headers WHERE id = $1::uuid FOR UPDATE`, budgetHeaderId);
      const header = locked[0];
      if (!header) throw new BudgetWriteError('That budget no longer exists.');
      if (header.status !== 'PENDING_APPROVAL' && header.status !== 'DRAFT') {
        throw new BudgetWriteError(`Budget ${header.budget_code} is ${header.status}; only a DRAFT or PENDING_APPROVAL budget can be rejected.`);
      }
      await tx.budgetHeader.update({ where: { id: budgetHeaderId }, data: { status: 'REJECTED', reviewedById: actor.userId, reviewedAt: new Date(), notes: `REJECTED: ${reason.trim().slice(0, 2000)}` } });
      await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_BUDGET, entityId: budgetHeaderId, action: 'REJECT', after: { reason: reason.trim(), budgetCode: header.budget_code } });
    });
    revalidateBudgets(budgetHeaderId);
    return { ok: true, message: 'Budget rejected.' };
  } catch (error) {
    if (error instanceof BudgetWriteError) return { error: error.message };
    console.error('[budgets] reject failed', error);
    return { error: 'The budget could not be rejected. No changes were committed.' };
  }
}

/** Lock an ACTIVE_APPROVED budget (→ LOCKED_CLOSED). No further edits possible. */
export async function lockBudgetAction(budgetHeaderId: string): Promise<BudgetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' };
  try {
    actor = await assertBudgetApproverRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Only the Director or CFO may lock a budget.' };
  }
  try {
    await db.$transaction(async (tx) => {
      const locked = await tx.$queryRawUnsafe<Array<{ id: string; status: string; budget_code: string }>>(
        `SELECT id, status, budget_code FROM public.budget_headers WHERE id = $1::uuid FOR UPDATE`, budgetHeaderId);
      const header = locked[0];
      if (!header) throw new BudgetWriteError('That budget no longer exists.');
      if (header.status !== 'ACTIVE_APPROVED') throw new BudgetWriteError(`Budget ${header.budget_code} is ${header.status}; only an ACTIVE_APPROVED budget can be locked.`);
      await tx.budgetHeader.update({ where: { id: budgetHeaderId }, data: { status: 'LOCKED_CLOSED', lockedAt: new Date() } });
      await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_BUDGET, entityId: budgetHeaderId, action: 'LOCK', after: { budgetCode: header.budget_code } });
    });
    revalidateBudgets(budgetHeaderId);
    return { ok: true, message: 'Budget locked.' };
  } catch (error) {
    if (error instanceof BudgetWriteError) return { error: error.message };
    console.error('[budgets] lock failed', error);
    return { error: 'The budget could not be locked. No changes were committed.' };
  }
}

// ---------------------------------------------------------------------------
//  Virements — maker-checker transfers between budget lines
// ---------------------------------------------------------------------------

const virementSchema = z.object({
  budgetHeaderId: z.string().uuid(),
  fromGlAccountId: z.string().uuid(),
  toGlAccountId: z.string().uuid(),
  fromDivision: z.enum(['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ']),
  toDivision: z.enum(['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ']),
  amountNgn: z.string().trim().regex(/^\d{1,15}(\.\d{1,2})?$/, 'Enter an amount in naira.'),
  reason: z.string().trim().min(3, 'Give a reason for the virement.').max(400),
});

export interface RequestVirementInput {
  budgetHeaderId: string;
  fromGlAccountId: string;
  toGlAccountId: string;
  fromDivision: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ';
  toDivision: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ';
  amountNgn: string;
  reason: string;
}

/**
 * Allocate a `VIR-YYMM-XXX` reference under an advisory lock inside the
 * transaction. Uses the current UTC year+month so the ref is readable at a
 * glance (a virement raised in December 2026 reads `VIR-2612-001`).
 */
async function allocateVirementRef(tx: { $executeRawUnsafe: (q: string, ...a: unknown[]) => Promise<number>; $queryRawUnsafe: <T>(q: string, ...a: unknown[]) => Promise<T> }, now = new Date()): Promise<string> {
  const yy = String(now.getUTCFullYear()).slice(-2);
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const prefix = `VIR-${yy}${mm}`;
  await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, `ref:budget_virements:${prefix}`);
  const rows = await tx.$queryRawUnsafe<Array<{ max_suffix: number | string | null }>>(
    `SELECT COALESCE(MAX(CAST(RIGHT(virement_ref, 3) AS INTEGER)), 0) AS max_suffix
       FROM public.budget_virements WHERE virement_ref LIKE $1`,
    `${prefix}-%`,
  );
  const next = Number(rows[0]?.max_suffix ?? 0) + 1;
  return `${prefix}-${String(next).padStart(3, '0')}`;
}

/** Request a virement (maker — ACCOUNTANT may do this; never approves it). */
export async function requestBudgetVirementAction(input: RequestVirementInput): Promise<BudgetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' };
  try {
    actor = await assertBudgetDraftRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Not authorised to request a virement.' };
  }
  const parsed = virementSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid virement input.' };
  const req = parsed.data;

  if (req.fromGlAccountId === req.toGlAccountId && req.fromDivision === req.toDivision) {
    return { error: 'A virement must move money to a different account or division.' };
  }
  const amount = toDecimal(req.amountNgn);
  if (amount.lte(0)) return { error: 'The virement amount must be greater than zero.' };

  try {
    const result = await db.$transaction(async (tx) => {
      const headerLock = await tx.$queryRawUnsafe<Array<{ id: string; status: string; budget_code: string; fiscal_year: number }>>(
        `SELECT id, status, budget_code, fiscal_year FROM public.budget_headers WHERE id = $1::uuid FOR UPDATE`, req.budgetHeaderId);
      const header = headerLock[0];
      if (!header) throw new BudgetWriteError('That budget no longer exists.');
      if (header.status !== 'ACTIVE_APPROVED') {
        throw new BudgetWriteError(`Budget ${header.budget_code} is ${header.status}; a virement can only be raised against an ACTIVE_APPROVED budget.`);
      }

      const virementRef = await allocateVirementRef(tx);
      const virement = await tx.budgetVirement.create({
        data: {
          virementRef,
          budgetHeaderId: header.id,
          fromGlAccountId: req.fromGlAccountId,
          toGlAccountId: req.toGlAccountId,
          fromDivision: req.fromDivision,
          toDivision: req.toDivision,
          amountNgn: amount.toFixed(2),
          reason: req.reason,
          status: 'PENDING',
          requestedById: actor.userId,
        },
      });
      await recordAuditLog(tx, {
        actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_VIREMENT, entityId: virement.id,
        action: 'REQUEST', after: { virementRef, amount: amount.toFixed(2), from: req.fromGlAccountId, to: req.toGlAccountId, reason: req.reason },
      });
      return { virementId: virement.id, virementRef };
    });
    revalidateBudgets(req.budgetHeaderId);
    return { ok: true, message: `Virement ${result.virementRef} requested — awaiting Director/CFO approval.`, ...result };
  } catch (error) {
    if (error instanceof BudgetWriteError) return { error: error.message };
    console.error('[budgets] request virement failed', error);
    return { error: 'The virement could not be requested. No changes were committed.' };
  }
}

/**
 * Approve a virement (checker — DIRECTOR/CFO only, not the requester).
 *
 * Under a FOR UPDATE lock on the virement and the two affected budget lines,
 * moves the money: the from-line's `virement_net_ngn` decreases and the
 * to-line's increases by the same amount, and both `revised_amount_ngn`
 * fields are recomputed as `budget_amount_ngn + virement_net_ngn` (the 0028
 * CHECK enforces the identity). The from-line may not go negative.
 */
export async function approveBudgetVirementAction(virementId: string): Promise<BudgetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' };
  try {
    actor = await assertBudgetApproverRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Only the Director or CFO may approve a virement.' };
  }
  if (!virementId) return { error: 'Choose a virement to approve.' };

  try {
    const result = await db.$transaction(async (tx) => {
      const locked = await tx.$queryRawUnsafe<Array<{ id: string; virement_ref: string; budget_header_id: string; from_gl_account_id: string | null; to_gl_account_id: string | null; from_division: string; to_division: string; amount_ngn: string; status: string; requested_by_id: string }>>(
        `SELECT id, virement_ref, budget_header_id, from_gl_account_id, to_gl_account_id, from_division::text, to_division::text, amount_ngn::text, status, requested_by_id
           FROM public.budget_virements WHERE id = $1::uuid FOR UPDATE`, virementId);
      const v = locked[0];
      if (!v) throw new BudgetWriteError('That virement no longer exists.');
      if (v.status !== 'PENDING') throw new BudgetWriteError(`Virement ${v.virement_ref} is ${v.status}; only a PENDING virement can be approved.`);
      if (v.requested_by_id === actor.userId) {
        throw new BudgetWriteError('DUAL_CONTROL: a virement must be approved by a different user than the one who requested it.');
      }
      if (!v.from_gl_account_id || !v.to_gl_account_id) throw new BudgetWriteError('The virement is missing a from/to GL account.');

      const amount = toDecimal(v.amount_ngn);

      //  Locate the affected budget lines. A virement transfers across the
      //  whole budget year for (glAccount, division); we adjust every month's
      //  line so the annual revised amount moves by the full virement.
      const fromLines = await tx.$queryRawUnsafe<Array<{ id: string; budget_amount_ngn: string; virement_net_ngn: string }>>(
        `SELECT id, budget_amount_ngn::text, virement_net_ngn::text FROM public.budget_lines
          WHERE budget_header_id = $1::uuid AND gl_account_id = $2::uuid AND division = $3::"BusinessDivision"
          ORDER BY fiscal_period_id FOR UPDATE`,
        v.budget_header_id, v.from_gl_account_id, v.from_division,
      );
      const toLines = await tx.$queryRawUnsafe<Array<{ id: string; budget_amount_ngn: string; virement_net_ngn: string }>>(
        `SELECT id, budget_amount_ngn::text, virement_net_ngn::text FROM public.budget_lines
          WHERE budget_header_id = $1::uuid AND gl_account_id = $2::uuid AND division = $3::"BusinessDivision"
          ORDER BY fiscal_period_id FOR UPDATE`,
        v.budget_header_id, v.to_gl_account_id, v.to_division,
      );
      if (fromLines.length === 0) throw new BudgetWriteError('The source account has no budget lines to vire from.');
      if (toLines.length === 0) throw new BudgetWriteError('The destination account has no budget lines to vire into.');

      //  Apply the delta to the LAST month of the source line (the residual
      //  month), and to the FIRST month of the destination line — keeping the
      //  earlier months of each spread intact so a single virement does not
      //  silently re-profile the whole year.
      const fromTarget = fromLines[fromLines.length - 1]!;
      const fromNetNow = toDecimal(fromTarget.virement_net_ngn);
      const toTarget = toLines[0]!;
      const toNetNow = toDecimal(toTarget.virement_net_ngn);

      const fromRevisedNew = toDecimal(fromTarget.budget_amount_ngn).plus(fromNetNow).minus(amount);
      if (fromRevisedNew.lt(0)) throw new BudgetWriteError('The source budget line does not have enough to vire that amount.');
      const fromNetNew = fromNetNow.minus(amount);
      await tx.budgetLine.update({
        where: { id: fromTarget.id },
        data: { virementNetNgn: fromNetNew.toFixed(2), revisedAmountNgn: fromRevisedNew.toFixed(2) },
      });

      const toRevisedNew = toDecimal(toTarget.budget_amount_ngn).plus(toNetNow).plus(amount);
      const toNetNew = toNetNow.plus(amount);
      await tx.budgetLine.update({
        where: { id: toTarget.id },
        data: { virementNetNgn: toNetNew.toFixed(2), revisedAmountNgn: toRevisedNew.toFixed(2) },
      });

      await tx.budgetVirement.update({
        where: { id: virementId },
        data: { status: 'APPROVED', reviewedById: actor.userId, reviewedAt: new Date(), fromBudgetLineId: fromTarget.id, toBudgetLineId: toTarget.id },
      });
      await recordAuditLog(tx, {
        actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_VIREMENT, entityId: virementId,
        action: 'APPROVE', after: { virementRef: v.virement_ref, amount: amount.toFixed(2) },
      });
      return { virementRef: v.virement_ref, amount: amount.toFixed(2) };
    });
    revalidateBudgets();
    return { ok: true, message: `Virement ${result.virementRef} approved — ₦${result.amount} moved.` };
  } catch (error) {
    if (error instanceof BudgetWriteError) return { error: error.message };
    console.error('[budgets] approve virement failed', error);
    return { error: 'The virement could not be approved. No changes were committed.' };
  }
}

/** Reject a PENDING virement. */
export async function rejectBudgetVirementAction(virementId: string, notes: string): Promise<BudgetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' };
  try {
    actor = await assertBudgetApproverRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Only the Director or CFO may reject a virement.' };
  }
  if (!virementId) return { error: 'Choose a virement.' };
  try {
    await db.$transaction(async (tx) => {
      const locked = await tx.$queryRawUnsafe<Array<{ id: string; status: string; virement_ref: string }>>(
        `SELECT id, status, virement_ref FROM public.budget_virements WHERE id = $1::uuid FOR UPDATE`, virementId);
      const v = locked[0];
      if (!v) throw new BudgetWriteError('That virement no longer exists.');
      if (v.status !== 'PENDING') throw new BudgetWriteError(`Virement ${v.virement_ref} is ${v.status}; only a PENDING virement can be rejected.`);
      await tx.budgetVirement.update({ where: { id: virementId }, data: { status: 'REJECTED', reviewedById: actor.userId, reviewedAt: new Date(), approvalNotes: notes.trim().slice(0, 2000) || null } });
      await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_VIREMENT, entityId: virementId, action: 'REJECT', after: { notes, virementRef: v.virement_ref } });
    });
    revalidateBudgets();
    return { ok: true, message: 'Virement rejected.' };
  } catch (error) {
    if (error instanceof BudgetWriteError) return { error: error.message };
    console.error('[budgets] reject virement failed', error);
    return { error: 'The virement could not be rejected. No changes were committed.' };
  }
}

// ---------------------------------------------------------------------------
//  Budget .xlsx upload importer
// ---------------------------------------------------------------------------

/**
 * Import an uploaded budget workbook (.xlsx) into a DRAFT budget header.
 *
 * The file is parsed in memory using the zero-dep `readXlsx`, its rows run
 * through `parseBudgetUploadRows` and every valid row is written to
 * `budget_lines`. Any bad row is reported by Excel row number — never dropped
 * silently. The import is atomic: a single bad row aborts the whole import.
 */
export async function importBudgetWorkbookAction(formData: FormData): Promise<BudgetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' };
  try {
    actor = await assertBudgetDraftRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Not authorised to import a budget.' };
  }
  const budgetHeaderId = String(formData.get('budgetHeaderId') ?? '');
  const file = formData.get('file');
  if (!budgetHeaderId) return { error: 'Choose a budget to import into.' };
  if (!(file instanceof File)) return { error: 'Attach an .xlsx file.' };
  if (file.size > 8 * 1024 * 1024) return { error: 'The workbook is larger than 8 MB.' };

  const buffer = Buffer.from(await file.arrayBuffer());
  let rows: BudgetUploadRow[] = [];
  try {
    const workbook = await readXlsx(buffer);
    const sheet = workbook.sheets[0];
    if (!sheet) return { error: 'The workbook has no readable sheet.' };
    const parsed = parseBudgetUploadRows(sheet.rows);
    if (parsed.errors.length > 0) {
      return { error: `Import rejected at Excel row ${parsed.errors[0]!.excelRow}: ${parsed.errors[0]!.message}` };
    }
    rows = parsed.rows;
  } catch (error) {
    return { error: `Could not read the workbook: ${error instanceof Error ? error.message : 'unknown error'}` };
  }
  if (rows.length === 0) return { error: 'The workbook contains no budget rows.' };

  try {
    const result = await db.$transaction(async (tx) => {
      const headerLock = await tx.$queryRawUnsafe<Array<{ id: string; status: string; fiscal_year: number }>>(
        `SELECT id, status, fiscal_year FROM public.budget_headers WHERE id = $1::uuid FOR UPDATE`, budgetHeaderId);
      const header = headerLock[0];
      if (!header) throw new BudgetWriteError('That budget no longer exists.');
      if (header.status !== 'DRAFT' && header.status !== 'REJECTED') {
        throw new BudgetWriteError(`Budget is ${header.status} — import only writes into a DRAFT budget.`);
      }

      const gls = await tx.glAccount.findMany({ select: { id: true, accountCode: true } });
      const glByCode = new Map(gls.map((g) => [g.accountCode, g.id]));
      const periods = await tx.fiscalPeriod.findMany({ where: { fiscalYear: header.fiscal_year }, select: { id: true, periodCode: true } });
      const periodByCode = new Map(periods.map((p) => [p.periodCode, p.id]));
      if (periods.length === 0) throw new BudgetWriteError(`Fiscal year ${header.fiscal_year} has no fiscal periods configured.`);

      let written = 0;
      for (const row of rows) {
        const glAccountId = glByCode.get(row.glAccountCode);
        if (!glAccountId) throw new BudgetWriteError(`GL account ${row.glAccountCode} is not in the chart of accounts.`);
        const fiscalPeriodId = periodByCode.get(row.fiscalPeriodCode);
        if (!fiscalPeriodId) throw new BudgetWriteError(`Fiscal period ${row.fiscalPeriodCode} does not exist for FY${header.fiscal_year}.`);

        const existing = await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id FROM public.budget_lines
            WHERE budget_header_id = $1::uuid AND gl_account_id = $2::uuid AND division = $3::"BusinessDivision" AND fiscal_period_id = $4::uuid
            FOR UPDATE`,
          header.id, glAccountId, row.division, fiscalPeriodId,
        );
        if (existing[0]) {
          await tx.budgetLine.update({
            where: { id: existing[0].id },
            data: { budgetAmountNgn: row.amountNgn.toFixed(2), virementNetNgn: 0, revisedAmountNgn: row.amountNgn.toFixed(2), notes: row.notes },
          });
        } else {
          await tx.budgetLine.create({
            data: {
              budgetHeaderId: header.id,
              glAccountId,
              division: row.division,
              fiscalPeriodId,
              budgetAmountNgn: row.amountNgn.toFixed(2),
              virementNetNgn: 0,
              revisedAmountNgn: row.amountNgn.toFixed(2),
              notes: row.notes,
            },
          });
        }
        written += 1;
      }
      await tx.budgetHeader.update({ where: { id: header.id }, data: { revisionNo: { increment: 1 } } });
      await recordAuditLog(tx, {
        actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_BUDGET, entityId: header.id,
        action: 'IMPORT_WORKBOOK', after: { rows: written, fileName: file.name },
      });
      return { written };
    });
    revalidateBudgets(budgetHeaderId);
    return { ok: true, message: `Imported ${result.written} budget line${result.written === 1 ? '' : 's'} from ${file.name}.` };
  } catch (error) {
    if (error instanceof BudgetWriteError) return { error: error.message };
    console.error('[budgets] import failed', error);
    return { error: 'The budget workbook could not be imported. No changes were committed.' };
  }
}

// ---------------------------------------------------------------------------
//  Pre-spend budget guard (read-only evaluation + optional override log)
// ---------------------------------------------------------------------------

export interface PreSpendGuardRequest {
  glAccountId: string;
  fiscalPeriodId: string;
  division: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ';
  requestedAmountNgn: string;
  sourceType: string;
  sourceRef?: string | null;
  sourceId?: string | null;
  /** TRUE when a Director/CFO has granted an override for this spend. */
  cfoOverrideGranted?: boolean;
  reason?: string | null;
}

/**
 * Evaluate the pre-spend budget guard for a request.
 *
 * Reads the governing ACTIVE_APPROVED budget header for the period's fiscal
 * year, finds the matching budget line, sums already-spent (posted journal
 * lines on the same account/period) and the request, then runs the engine's
 * guard. The result is logged to `budget_override_logs` whenever the guard
 * status is WATCH, WARN, BLOCK or NO_BUDGET — an advisory overrun is still a
 * fact worth recording.
 */
export async function evaluatePreSpendBudgetGuardAction(request: PreSpendGuardRequest): Promise<BudgetActionState> {
  const session = await requireActionSession('accounting.read');
  if (!request.glAccountId || !request.fiscalPeriodId) return { error: 'Choose the account and period.' };

  const period = await db.fiscalPeriod.findUnique({ where: { id: request.fiscalPeriodId }, select: { id: true, fiscalYear: true, periodCode: true } });
  if (!period) return { error: 'That fiscal period does not exist.' };

  const header = await db.budgetHeader.findFirst({
    where: { fiscalYear: period.fiscalYear, status: 'ACTIVE_APPROVED' },
    orderBy: [{ divisionScope: 'asc' }],
    select: { id: true, enforcementMode: true, watchUtilizationPct: true, divisionScope: true },
  });

  if (!header) {
    const result = evaluatePreSpendBudgetGuard({
      requestedAmountNgn: request.requestedAmountNgn,
      budgetNgn: 0,
      enforcementMode: 'ADVISORY_WARNING',
      cfoOverrideGranted: request.cfoOverrideGranted ?? false,
    });
    await db.$transaction(async (tx) => {
      await tx.budgetOverrideLog.create({
        data: {
          glAccountId: request.glAccountId, division: request.division, fiscalYear: period.fiscalYear, fiscalPeriodId: period.id,
          requestedAmountNgn: toDecimal(request.requestedAmountNgn).toFixed(2), availableBudgetNgn: '0',
          guardStatus: result.status, enforcementMode: result.enforcementMode, overrideGranted: request.cfoOverrideGranted ?? false,
          sourceType: request.sourceType.slice(0, 60), sourceRef: request.sourceRef ?? null, sourceId: request.sourceId ?? null,
          reason: request.reason ?? null, actorId: session.userId,
        },
      });
    });
    return { ok: true, message: result.message, guard: result };
  }

  const line = await db.budgetLine.findFirst({
    where: { budgetHeaderId: header.id, glAccountId: request.glAccountId, division: request.division, fiscalPeriodId: period.id },
    select: { id: true, budgetAmountNgn: true, revisedAmountNgn: true, virementNetNgn: true },
  });
  const budget = line ? (toDecimal(line.revisedAmountNgn).isZero() && !toDecimal(line.budgetAmountNgn).isZero() ? toDecimal(line.budgetAmountNgn) : toDecimal(line.revisedAmountNgn)) : toDecimal(0);

  //  Already-spent: net posted journal movement on the same account & period.
  const spentRows = await db.$queryRawUnsafe<Array<{ spent: string }>>(
    `SELECT COALESCE(SUM(jl.debit_ngn - jl.credit_ngn), 0)::text AS spent
       FROM public.journal_lines jl
       JOIN public.journal_entries je ON je.id = jl.journal_entry_id
       JOIN public.fiscal_periods fp ON fp.id = $1::uuid
      WHERE jl.gl_account_id = $2::uuid AND jl.division = $3::"BusinessDivision"
        AND je.entry_date >= fp.start_date AND je.entry_date <= fp.end_date`,
    period.id, request.glAccountId, request.division,
  );
  const spent = toDecimal(spentRows[0]?.spent ?? 0);

  const result = evaluatePreSpendBudgetGuard({
    requestedAmountNgn: request.requestedAmountNgn,
    budgetNgn: budget,
    actualToDateNgn: spent.abs().lt(spent) ? spent.abs() : spent, // cost accounts are debit-positive
    enforcementMode: header.enforcementMode as EnforcementMode,
    watchUtilizationPct: header.watchUtilizationPct,
    cfoOverrideGranted: request.cfoOverrideGranted ?? false,
  });

  if (result.status !== 'OK') {
    await db.$transaction(async (tx) => {
      await tx.budgetOverrideLog.create({
        data: {
          budgetHeaderId: header.id,
          budgetLineId: line?.id ?? null,
          glAccountId: request.glAccountId,
          division: request.division,
          fiscalYear: period.fiscalYear,
          fiscalPeriodId: period.id,
          requestedAmountNgn: result.requestedAmountNgn.toFixed(2),
          availableBudgetNgn: (result.availableBeforeNgn.lt(0) ? toDecimal(0) : result.availableBeforeNgn).toFixed(2),
          utilizationPct: result.utilizationAfterPct === null ? null : result.utilizationAfterPct.toFixed(3),
          guardStatus: result.status,
          enforcementMode: result.enforcementMode,
          overrideGranted: request.cfoOverrideGranted ?? false,
          sourceType: request.sourceType.slice(0, 60),
          sourceRef: request.sourceRef ?? null,
          sourceId: request.sourceId ?? null,
          reason: request.reason ?? null,
          actorId: session.userId,
        },
      });
      await recordAuditLog(tx, {
        actorId: session.userId, actorRole: session.role, entityType: AUDIT_OVERRIDE, entityId: line?.id ?? header.id,
        action: 'GUARD_EVALUATE', after: { guardStatus: result.status, requested: result.requestedAmountNgn.toFixed(2), available: result.availableBeforeNgn.toFixed(2) },
      });
    });
  }

  return { ok: result.allow, message: result.message, guard: result };
}

// ---------------------------------------------------------------------------
//  Read helper — budget-implied target preview (serialisable)
// ---------------------------------------------------------------------------

/** Compute and return the comprehensive variance table for a budget header. */
export async function budgetVariancePreviewAction(budgetHeaderId: string) {
  await requireActionSession('accounting.read');
  const header = await db.budgetHeader.findUnique({ where: { id: budgetHeaderId }, select: { id: true, fiscalYear: true, divisionScope: true } });
  if (!header) return { lines: [], totals: null };
  const lines = await db.budgetLine.findMany({
    where: { budgetHeaderId },
    select: { glAccountId: true, division: true, revisedAmountNgn: true, budgetAmountNgn: true },
  });
  const glIds = [...new Set(lines.map((l) => l.glAccountId))];
  const gls = await db.glAccount.findMany({ where: { id: { in: glIds } }, select: { id: true, accountCode: true, name: true, accountType: true } });
  const glById = new Map(gls.map((g) => [g.id, g]));
  const budgetByKey = new Map<string, Decimal>();
  for (const l of lines) {
    const amount = toDecimal(l.revisedAmountNgn).isZero() && !toDecimal(l.budgetAmountNgn).isZero() ? toDecimal(l.budgetAmountNgn) : toDecimal(l.revisedAmountNgn);
    const key = `${l.glAccountId}|${l.division}`;
    budgetByKey.set(key, (budgetByKey.get(key) ?? toDecimal(0)).plus(amount));
  }
  const inputLines = [...budgetByKey.entries()].map(([key, budget]) => {
    const [glAccountId, division] = key.split('|');
    const gl = glById.get(glAccountId!);
    return {
      glAccountCode: gl?.accountCode ?? '????',
      glAccountName: gl?.name ?? 'Unknown account',
      glAccountType: gl?.accountType ?? 'EXPENSE',
      division: division as 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ',
      budgetNgn: budget,
      actualNgn: Decimal(0),
      encumbranceNgn: Decimal(0),
    };
  });
  const variance = computeComprehensiveBudgetVariance(inputLines);
  return {
    lines: variance.lines.map((l) => ({
      glAccountCode: l.glAccountCode, glAccountName: l.glAccountName, glAccountType: l.glAccountType, division: l.division,
      budgetNgn: l.budgetNgn.toString(), actualNgn: l.actualNgn.toString(), encumbranceNgn: l.encumbranceNgn.toString(),
      availableNgn: l.availableNgn.toString(), utilizationPct: l.utilizationPct?.toString() ?? null, status: l.status,
    })),
    totals: variance.totals ? {
      budgetNgn: variance.totals.budgetNgn.toString(), actualNgn: variance.totals.actualNgn.toString(),
      encumbranceNgn: variance.totals.encumbranceNgn.toString(), availableNgn: variance.totals.availableNgn.toString(),
      varianceNgn: variance.totals.varianceNgn.toString(), utilizationPct: variance.totals.utilizationPct?.toString() ?? null,
    } : null,
  };
}
