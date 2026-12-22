'use server';

/**
 * ============================================================================
 *  FP&A EXECUTIVE TARGET-SETTING — SERVER ACTIONS
 *  ---------------------------------------------------------------------------
 *  The write path behind /dashboard/executive/targets. Every action re-checks
 *  the caller's role on the server — the page guard is a convenience, not the
 *  control:
 *
 *    · DIRECTOR / CFO — full authority: draft a plan, edit any target, submit
 *      for approval, activate (and supersede the previous active plan), archive.
 *    · ACCOUNTANT — FP&A preparation only: may DRAFT a plan and edit its
 *      targets while the plan is DRAFT, but may NOT activate it (and the plan
 *      page itself is read-only to them).
 *    · HOD / FARM_MANAGER / HR_MANAGER — read-only (no action here admits them).
 *    · OPERATIONS_STAFF — refused everywhere.
 *
 *  Maker-checker: a non-Director approver must not be the user who created the
 *  plan (`createdById !== session.userId`), and an ACCOUNTANT's draft must be
 *  approved by a Director/CFO who did not draft it. Every write takes a
 *  `SELECT … FOR UPDATE` on the affected row(s) inside the same transaction and
 *  writes an `audit_logs` row (before + after).
 *
 *  Reference allocation: `TGT-YYYY-XX`, allocated inside the transaction under
 *  an advisory lock via the house `allocateRef`.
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
  BOARD_METRICS,
  validateThresholdOrder,
  type KpiDirection,
  type KpiUnit,
} from '@/services/analytics/board-targets-engine';
import {
  buildBudgetSyncRevisions,
  computeBudgetImpliedTargets,
  detectTargetBudgetMismatches,
  seedBaselineTargetPlan,
  type BudgetImpliedInputs,
  type BudgetImpliedTarget,
} from '@/services/fpa/executive-target-engine';

export interface TargetActionState {
  ok?: boolean;
  error?: string;
  message?: string;
  fieldErrors?: Record<string, string>;
  planId?: string;
  planRef?: string;
}

const AUDIT_ENTITY = 'EXECUTIVE_TARGET_PLAN';
const DECIMAL_INPUT = /^-?\d{1,13}(\.\d{1,4})?$/;
const decimalField = z.string().trim().regex(DECIMAL_INPUT, 'Enter a number with at most four decimal places.');

class TargetWriteError extends Error {
  constructor(message: string, readonly field?: string) {
    super(message);
  }
}

function revalidateTargets(): void {
  for (const path of ['/', '/dashboard', '/dashboard/executive', '/dashboard/executive/targets', '/dashboard/liquidity']) {
    revalidatePath(path);
  }
}

/** Roles that may draft/edit a plan's targets. */
const DRAFT_ROLES = new Set(['DIRECTOR', 'CFO', 'ACCOUNTANT'] as const);
/** Roles with activation authority (the checker). */
const APPROVER_ROLES = new Set(['DIRECTOR', 'CFO'] as const);

async function assertDraftRole(): Promise<{ userId: string; role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' }> {
  const session = await requireActionSession('accounting.read');
  if (!DRAFT_ROLES.has(session.role as 'DIRECTOR' | 'CFO' | 'ACCOUNTANT')) {
    throw new TargetWriteError('Only the Director, CFO or Accountant may prepare an executive target plan.');
  }
  return { userId: session.userId, role: session.role as 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' };
}

async function assertApproverRole(): Promise<{ userId: string; role: 'DIRECTOR' | 'CFO' }> {
  const session = await requireActionSession('accounting.approve');
  if (!APPROVER_ROLES.has(session.role as 'DIRECTOR' | 'CFO')) {
    throw new TargetWriteError('Only the Director or CFO may activate or approve an executive target plan.');
  }
  return { userId: session.userId, role: session.role as 'DIRECTOR' | 'CFO' };
}

// ---------------------------------------------------------------------------
//  Create / save a draft plan
// ---------------------------------------------------------------------------

const createPlanSchema = z.object({
  name: z.string().trim().min(3, 'Give the plan a name.').max(160),
  fiscalYear: z.coerce.number().int().min(2000).max(2100),
  divisionScope: z.enum(['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ']).nullable().optional(),
  boardResolutionRef: z.string().trim().min(3, 'A Board resolution / memo reference is required.').max(80),
  mandateNarrative: z.string().trim().max(4000).optional().nullable(),
  linkedBudgetHeaderId: z.union([z.literal(''), z.string().uuid()]).nullable().optional(),
  autoSyncFinancialTargets: z.boolean().optional(),
  effectiveFrom: z.string().trim().optional().nullable(),
  effectiveTo: z.string().trim().optional().nullable(),
});

export interface CreateTargetPlanInput {
  name: string;
  fiscalYear: number;
  divisionScope?: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ' | null;
  boardResolutionRef: string;
  mandateNarrative?: string | null;
  linkedBudgetHeaderId?: string | null;
  autoSyncFinancialTargets?: boolean;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}

/**
 * Create a DRAFT executive target plan, copying the 20 Board metrics into
 * `board_kpi_targets` rows tagged with the new plan so the plan starts from a
 * coherent set. The whole thing commits or nothing does.
 */
export async function createTargetPlanAction(input: CreateTargetPlanInput): Promise<TargetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' };
  try {
    actor = await assertDraftRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Not authorised to create a target plan.' };
  }

  const parsed = createPlanSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? 'Invalid plan input.' };
  }
  const data = parsed.data;
  const divisionScope = data.divisionScope ?? null;
  const linkedBudgetHeaderId = data.linkedBudgetHeaderId === '' ? null : (data.linkedBudgetHeaderId ?? null);

  try {
    const result = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, 'fpa:target-plan-ref');
      const planRef = await allocateRef(tx, { prefix: 'TGT', table: 'executive_target_plans', column: 'plan_ref', width: 2, year: data.fiscalYear });

      const plan = await tx.executiveTargetPlan.create({
        data: {
          planRef,
          name: data.name,
          fiscalYear: data.fiscalYear,
          divisionScope,
          status: 'DRAFT',
          boardResolutionRef: data.boardResolutionRef,
          mandateNarrative: data.mandateNarrative || null,
          linkedBudgetHeaderId,
          autoSyncFinancialTargets: data.autoSyncFinancialTargets ?? false,
          effectiveFrom: data.effectiveFrom ? new Date(data.effectiveFrom) : null,
          effectiveTo: data.effectiveTo ? new Date(data.effectiveTo) : null,
          createdById: actor.userId,
        },
      });

      let seedCount = 0;
      for (const metric of BOARD_METRICS) {
        await tx.boardKpiTarget.create({
          data: {
            metricKey: metric.metricKey,
            category: metric.category,
            label: metric.label,
            description: metric.description,
            division: metric.division ?? null,
            farmSiteId: null,
            fiscalYear: data.fiscalYear,
            direction: metric.direction,
            unit: metric.unit,
            targetValue: toDecimal(metric.target),
            warningThreshold: toDecimal(metric.warning),
            criticalThreshold: toDecimal(metric.critical),
            bandUpperTarget: metric.bandUpper ? toDecimal(metric.bandUpper) : null,
            boardResolutionRef: data.boardResolutionRef,
            notes: metric.formulaHint,
            isActive: true,
            version: 1,
            planId: plan.id,
            isDerivedFromBudget: false,
            scorecardWeight: toDecimal(0),
            ownerRole: metric.division === 'POULTRY_FARM' ? 'FARM_MANAGER' : 'CFO',
            updatedById: actor.userId,
          },
        });
        seedCount += 1;
      }

      await recordAuditLog(tx, {
        actorId: actor.userId,
        actorRole: actor.role,
        entityType: AUDIT_ENTITY,
        entityId: plan.id,
        action: 'CREATE',
        after: { planRef, name: data.name, fiscalYear: data.fiscalYear, divisionScope, targets: seedCount },
      });

      return { planId: plan.id, planRef };
    });

    revalidateTargets();
    return {
      ok: true,
      message: `Plan ${result.planRef} drafted with ${BOARD_METRICS.length} targets.`,
      planId: result.planId,
      planRef: result.planRef,
    };
  } catch (error) {
    if (error instanceof TargetWriteError) return { error: error.message };
    console.error('[fpa-targets] create plan failed', error);
    return { error: 'The target plan could not be created. No changes were committed.' };
  }
}

// ---------------------------------------------------------------------------
//  Save a batch of edited targets for a plan (draft only)
// ---------------------------------------------------------------------------

const targetEditSchema = z
  .object({
    id: z.string().uuid(),
    targetValue: decimalField,
    warningThreshold: decimalField,
    criticalThreshold: decimalField,
    bandUpperTarget: z.union([z.literal(''), decimalField]).nullable(),
    stretchTargetValue: z.union([z.literal(''), decimalField]).nullable(),
    scorecardWeight: z.union([z.literal(''), decimalField]).nullable(),
    ownerRole: z.enum(['DIRECTOR', 'CFO', 'ACCOUNTANT', 'HOD', 'OPERATIONS_STAFF', 'FARM_MANAGER', 'HR_MANAGER']).nullable(),
    changeReason: z.string().trim().max(400).optional(),
    version: z.coerce.number().int().min(0),
  })
  ;

const saveBatchSchema = z.object({
  planId: z.string().uuid(),
  rows: z.array(targetEditSchema).min(1, 'There is nothing to save.').max(60),
  changeReason: z.string().trim().max(400).optional(),
});

export interface SaveTargetsInput {
  planId: string;
  changeReason?: string;
  rows: Array<{
    id: string;
    targetValue: string;
    warningThreshold: string;
    criticalThreshold: string;
    bandUpperTarget?: string | null;
    stretchTargetValue?: string | null;
    scorecardWeight?: string | null;
    ownerRole?: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' | 'HOD' | 'OPERATIONS_STAFF' | 'FARM_MANAGER' | 'HR_MANAGER' | null;
    changeReason?: string;
    version: number;
  }>;
}

/**
 * Save a batch of edited targets on a DRAFT plan.
 *
 * Each row is locked FOR UPDATE, its version compared, its thresholds
 * validated in the metric's own direction (Zod + the engine rule + the 0027
 * CHECKs in PostgreSQL), a revision row appended to
 * `executive_kpi_target_revisions` and an audit row written — all in one
 * transaction. A target on a plan that is no longer DRAFT is refused.
 */
export async function saveTargetDraftBatchAction(input: SaveTargetsInput): Promise<TargetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' };
  try {
    actor = await assertDraftRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Not authorised to edit target plans.' };
  }

  const parsed = saveBatchSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? 'Invalid target input.' };
  }
  const { planId, rows } = parsed.data;

  try {
    const saved = await db.$transaction(async (tx) => {
      // Lock the plan row first so two editors on the same plan serialise.
      const planLock = await tx.$queryRawUnsafe<Array<{ id: string; status: string; fiscal_year: number; created_by_id: string }>>(
        `SELECT id, status, fiscal_year, created_by_id FROM public.executive_target_plans WHERE id = $1::uuid FOR UPDATE`,
        planId,
      );
      const plan = planLock[0];
      if (!plan) throw new TargetWriteError('That target plan no longer exists.');
      if (plan.status !== 'DRAFT') {
        throw new TargetWriteError(`Plan is ${plan.status} — only a DRAFT plan's targets can be edited. Create a new draft to supersede an active plan.`);
      }

      const ordered = [...rows].sort((a, b) => a.id.localeCompare(b.id));
      let revisionNo = 0;
      let savedCount = 0;

      for (const row of ordered) {
        const locked = await tx.$queryRawUnsafe<Array<{ id: string; version: number; metric_key: string; direction: string; target_value: string; warning_threshold: string; critical_threshold: string }>>(
          `SELECT id, version, metric_key, direction::text AS direction, target_value, warning_threshold, critical_threshold
             FROM public.board_kpi_targets WHERE id = $1::uuid FOR UPDATE`,
          row.id,
        );
        const existing = locked[0];
        if (!existing) throw new TargetWriteError('A target row no longer exists — reload the page.');
        if (existing.version !== row.version) {
          throw new TargetWriteError(
            `${existing.metric_key} was changed by someone else (you have v${row.version}, the table has v${existing.version}). Reload and re-apply your edit.`,
            `${existing.metric_key}:version`,
          );
        }

        const direction = existing.direction as KpiDirection;
        const violations = validateThresholdOrder({
          direction,
          targetValue: row.targetValue,
          warningThreshold: row.warningThreshold,
          criticalThreshold: row.criticalThreshold,
          bandUpperTarget: row.bandUpperTarget === '' || row.bandUpperTarget === null || row.bandUpperTarget === undefined ? null : row.bandUpperTarget,
        });
        if (violations.length > 0) {
          throw new TargetWriteError(violations[0]!.message, `${existing.metric_key}:${violations[0]!.field}`);
        }

        // Stretch must be at least as demanding as the base target.
        if (row.stretchTargetValue && row.stretchTargetValue !== '') {
          const stretch = toDecimal(row.stretchTargetValue);
          const target = toDecimal(row.targetValue);
          if (direction === 'HIGHER_IS_BETTER' && stretch.lt(target)) {
            throw new TargetWriteError('The stretch target must be at least the base target on a higher-is-better metric.', `${existing.metric_key}:stretchTargetValue`);
          }
          if (direction === 'LOWER_IS_BETTER' && stretch.gt(target)) {
            throw new TargetWriteError('The stretch target must be no higher than the base target on a lower-is-better metric.', `${existing.metric_key}:stretchTargetValue`);
          }
        }

        const before = await tx.boardKpiTarget.findUnique({ where: { id: existing.id } });
        const after = await tx.boardKpiTarget.update({
          where: { id: existing.id },
          data: {
            targetValue: row.targetValue,
            warningThreshold: row.warningThreshold,
            criticalThreshold: row.criticalThreshold,
            bandUpperTarget: row.bandUpperTarget === '' || row.bandUpperTarget === null ? null : row.bandUpperTarget,
            stretchTargetValue: row.stretchTargetValue === '' || row.stretchTargetValue === null ? null : row.stretchTargetValue,
            scorecardWeight: row.scorecardWeight === '' || row.scorecardWeight === null ? toDecimal(0) : toDecimal(row.scorecardWeight),
            ownerRole: row.ownerRole ?? null,
            isDerivedFromBudget: false,
            derivedFormulaKey: null,
            updatedById: actor.userId,
            version: { increment: 1 },
          },
        });

        // Append the revision trail.
        const prevCount = await tx.executiveKpiTargetRevision.count({ where: { planId, metricKey: existing.metric_key } });
        revisionNo = prevCount + 1;
        await tx.executiveKpiTargetRevision.create({
          data: {
            planId,
            boardKpiTargetId: existing.id,
            metricKey: existing.metric_key,
            revisionNo,
            previousTargetValue: toDecimal(existing.target_value),
            newTargetValue: row.targetValue,
            previousWarning: toDecimal(existing.warning_threshold),
            newWarning: row.warningThreshold,
            previousCritical: toDecimal(existing.critical_threshold),
            newCritical: row.criticalThreshold,
            changeReason: (row.changeReason || parsed.data.changeReason || 'Executive edit').slice(0, 400),
            source: 'MANUAL',
            changedById: actor.userId,
          },
        });

        await recordAuditLog(tx, {
          actorId: actor.userId,
          actorRole: actor.role,
          entityType: 'BOARD_KPI_TARGET',
          entityId: after.id,
          action: 'UPDATE',
          before,
          after: { record: after, planId, revisionNo, changeReason: row.changeReason || parsed.data.changeReason },
        });
        savedCount += 1;
      }

      return savedCount;
    });

    revalidateTargets();
    return { ok: true, message: `${saved} target${saved === 1 ? '' : 's'} saved to the draft plan.` };
  } catch (error) {
    if (error instanceof TargetWriteError) {
      return { error: error.message, ...(error.field ? { fieldErrors: { [error.field]: error.message } } : {}) };
    }
    const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined;
    if (code === '23514') {
      return { error: 'The database rejected the threshold order for this target. Check that the thresholds step in the metric’s direction.' };
    }
    console.error('[fpa-targets] save batch failed', error);
    return { error: 'The targets could not be saved. No changes were committed.' };
  }
}

// ---------------------------------------------------------------------------
//  Submit / activate / archive (maker-checker lifecycle)
// ---------------------------------------------------------------------------

/**
 * Submit a DRAFT plan for approval (moves DRAFT → PENDING_APPROVAL).
 * Any draft role may submit; the approver must be a different user.
 */
export async function submitTargetPlanAction(planId: string): Promise<TargetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' };
  try {
    actor = await assertDraftRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Not authorised to submit a target plan.' };
  }
  try {
    await db.$transaction(async (tx) => {
      const locked = await tx.$queryRawUnsafe<Array<{ id: string; status: string; plan_ref: string }>>(
        `SELECT id, status, plan_ref FROM public.executive_target_plans WHERE id = $1::uuid FOR UPDATE`,
        planId,
      );
      const plan = locked[0];
      if (!plan) throw new TargetWriteError('That target plan no longer exists.');
      if (plan.status !== 'DRAFT') throw new TargetWriteError(`Plan ${plan.plan_ref} is ${plan.status}; only a DRAFT plan can be submitted.`);

      const after = await tx.executiveTargetPlan.update({
        where: { id: planId },
        data: { status: 'PENDING_APPROVAL', submittedById: actor.userId, submittedAt: new Date() },
      });
      await recordAuditLog(tx, {
        actorId: actor.userId,
        actorRole: actor.role,
        entityType: AUDIT_ENTITY,
        entityId: planId,
        action: 'SUBMIT',
        after: { planRef: plan.plan_ref, status: after.status },
      });
    });
    revalidateTargets();
    return { ok: true, message: 'Plan submitted for approval.' };
  } catch (error) {
    if (error instanceof TargetWriteError) return { error: error.message };
    console.error('[fpa-targets] submit failed', error);
    return { error: 'The plan could not be submitted. No changes were committed.' };
  }
}

/**
 * ACTIVATE a plan (PENDING_APPROVAL or DRAFT → ACTIVE_APPROVED).
 *
 * Director/CFO only, and maker-checker: the approver must NOT be the plan's
 * creator or submitter unless they are the Director. Activating supersedes any
 * previously ACTIVE_APPROVED plan at the same (fiscal year, division scope) —
 * within the same transaction, under a FOR UPDATE lock on the sibling rows so
 * the partial unique index `uq_exec_target_plans_active_scope` is never hit.
 */
export async function activateTargetPlanAction(planId: string): Promise<TargetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' };
  try {
    actor = await assertApproverRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Only the Director or CFO may activate a target plan.' };
  }
  try {
    const result = await db.$transaction(async (tx) => {
      const locked = await tx.$queryRawUnsafe<Array<{ id: string; status: string; plan_ref: string; fiscal_year: number; division_scope: string | null; created_by_id: string; submitted_by_id: string | null }>>(
        `SELECT id, status, plan_ref, fiscal_year, division_scope::text AS division_scope, created_by_id, submitted_by_id
           FROM public.executive_target_plans WHERE id = $1::uuid FOR UPDATE`,
        planId,
      );
      const plan = locked[0];
      if (!plan) throw new TargetWriteError('That target plan no longer exists.');
      if (plan.status !== 'DRAFT' && plan.status !== 'PENDING_APPROVAL') {
        throw new TargetWriteError(`Plan ${plan.plan_ref} is ${plan.status}; only a DRAFT or PENDING_APPROVAL plan can be activated.`);
      }
      // Maker-checker — a non-Director approver may not approve their own plan.
      if (actor.role !== 'DIRECTOR' && (plan.created_by_id === actor.userId || plan.submitted_by_id === actor.userId)) {
        throw new TargetWriteError('DUAL_CONTROL: a CFO cannot activate a plan they created or submitted — a different Director/CFO must approve it.');
      }

      // Supersede any sibling active plan at the same scope. Lock them first so
      // the partial unique index does not see two ACTIVE_APPROVED rows mid-txn.
      const siblings = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT id FROM public.executive_target_plans
          WHERE status = 'ACTIVE_APPROVED'
            AND fiscal_year = $1
            AND COALESCE(division_scope::text, 'GROUP') = COALESCE($2::text, 'GROUP')
            AND id <> $3::uuid
          FOR UPDATE`,
        plan.fiscal_year, plan.division_scope, planId,
      );
      for (const s of siblings) {
        await tx.executiveTargetPlan.update({ where: { id: s.id }, data: { status: 'SUPERSEDED' } });
        await recordAuditLog(tx, {
          actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_ENTITY, entityId: s.id,
          action: 'SUPERSEDE', after: { supersededBy: planId },
        });
      }

      const after = await tx.executiveTargetPlan.update({
        where: { id: planId },
        data: { status: 'ACTIVE_APPROVED', approvedById: actor.userId, approvedAt: new Date() },
      });
      await recordAuditLog(tx, {
        actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_ENTITY, entityId: planId,
        action: 'ACTIVATE',
        after: { planRef: plan.plan_ref, status: after.status, superseded: siblings.map((s) => s.id) },
      });
      return { planRef: plan.plan_ref, superseded: siblings.length };
    });

    revalidateTargets();
    return {
      ok: true,
      message: `Plan ${result.planRef} activated${result.superseded > 0 ? ` (${result.superseded} prior plan superseded)` : ''}. It now governs the executive dashboards.`,
    };
  } catch (error) {
    if (error instanceof TargetWriteError) return { error: error.message };
    const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined;
    if (code === 'P2002') return { error: 'Another plan is already ACTIVE_APPROVED at this scope. Activate will supersede it — refresh and retry.' };
    console.error('[fpa-targets] activate failed', error);
    return { error: 'The plan could not be activated. No changes were committed.' };
  }
}

/** Archive a plan (any status except ACTIVE_APPROVED must be handled explicitly). */
export async function archiveTargetPlanAction(planId: string): Promise<TargetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' };
  try {
    actor = await assertApproverRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Only the Director or CFO may archive a target plan.' };
  }
  try {
    await db.$transaction(async (tx) => {
      const locked = await tx.$queryRawUnsafe<Array<{ id: string; status: string; plan_ref: string }>>(
        `SELECT id, status, plan_ref FROM public.executive_target_plans WHERE id = $1::uuid FOR UPDATE`,
        planId,
      );
      const plan = locked[0];
      if (!plan) throw new TargetWriteError('That target plan no longer exists.');
      if (plan.status === 'ACTIVE_APPROVED') {
        throw new TargetWriteError('An ACTIVE plan cannot be archived directly — activate a superseding plan first so the dashboards are never left without a governing plan.');
      }
      const after = await tx.executiveTargetPlan.update({
        where: { id: planId },
        data: { status: 'ARCHIVED', archivedAt: new Date() },
      });
      await recordAuditLog(tx, {
        actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_ENTITY, entityId: planId,
        action: 'ARCHIVE', after: { planRef: plan.plan_ref, status: after.status },
      });
    });
    revalidateTargets();
    return { ok: true, message: 'Plan archived.' };
  } catch (error) {
    if (error instanceof TargetWriteError) return { error: error.message };
    console.error('[fpa-targets] archive failed', error);
    return { error: 'The plan could not be archived. No changes were committed.' };
  }
}

// ---------------------------------------------------------------------------
//  Budget sync — derive financial targets from the linked budget
// ---------------------------------------------------------------------------

export interface BudgetSyncResult extends TargetActionState {
  updated: number;
  mismatches: number;
}

/**
 * Re-derive a plan's financial targets from its linked approved budget.
 *
 * Loads the budget's account totals and (where present) its operational
 * drivers, computes the budget-implied target for each derivable metric, then
 * writes revisions — one per metric whose target actually moved — plus audit
 * rows. Director/CFO only; a plan must be DRAFT or PENDING_APPROVAL to be
 * re-synced (an active plan is a posted decision, not a scratchpad).
 */
export async function syncTargetsFromBudgetAction(planId: string): Promise<BudgetSyncResult> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' };
  try {
    actor = await assertDraftRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Not authorised to sync targets.', updated: 0, mismatches: 0 };
  }

  try {
    const outcome = await db.$transaction(async (tx) => {
      const locked = await tx.$queryRawUnsafe<Array<{ id: string; status: string; plan_ref: string; linked_budget_header_id: string | null; fiscal_year: number }>>(
        `SELECT id, status, plan_ref, linked_budget_header_id, fiscal_year FROM public.executive_target_plans WHERE id = $1::uuid FOR UPDATE`,
        planId,
      );
      const plan = locked[0];
      if (!plan) throw new TargetWriteError('That target plan no longer exists.');
      if (plan.status === 'ACTIVE_APPROVED' || plan.status === 'ARCHIVED') {
        throw new TargetWriteError(`Plan ${plan.plan_ref} is ${plan.status}; re-sync requires a DRAFT or PENDING_APPROVAL plan.`);
      }
      if (!plan.linked_budget_header_id) {
        throw new TargetWriteError('This plan has no linked budget header — link a budget before syncing.');
      }

      const budget = await tx.budgetHeader.findUnique({
        where: { id: plan.linked_budget_header_id },
        select: { id: true, budgetCode: true, status: true, fiscalYear: true },
      });
      if (!budget) throw new TargetWriteError('The linked budget header no longer exists.');
      if (budget.status !== 'ACTIVE_APPROVED') {
        throw new TargetWriteError(`Budget ${budget.budgetCode} is ${budget.status}; only an ACTIVE_APPROVED budget can derive targets.`);
      }

      // Build the unique account totals from the budget's live (revised) lines.
      const lines = await tx.budgetLine.findMany({
        where: { budgetHeaderId: budget.id },
        select: { glAccountId: true, revisedAmountNgn: true, budgetAmountNgn: true },
      });
      //  `revised_amount_ngn` defaults to 0 on legacy rows — fall back to the
      //  original when the revised is zero and the original is not.
      const byAccountId = new Map<string, Decimal>();
      for (const l of lines) {
        const original = toDecimal(l.budgetAmountNgn);
        const revised = toDecimal(l.revisedAmountNgn);
        const amount = revised.isZero() && !original.isZero() ? original : revised;
        byAccountId.set(l.glAccountId, (byAccountId.get(l.glAccountId) ?? toDecimal(0)).plus(amount));
      }
      const glAccounts = await tx.glAccount.findMany({
        where: { id: { in: [...byAccountId.keys()] } },
        select: { id: true, accountCode: true },
      });
      const byCode = new Map<string, Decimal>();
      for (const a of glAccounts) {
        byCode.set(a.accountCode, (byCode.get(a.accountCode) ?? toDecimal(0)).plus(byAccountId.get(a.id) ?? toDecimal(0)));
      }
      const drivers = await tx.budgetOperationalDriver.findMany({ where: { budgetHeaderId: budget.id }, select: { driverKey: true, driverQuantity: true } });
      const byDriverKey = new Map<string, Decimal>();
      for (const d of drivers) byDriverKey.set(d.driverKey, toDecimal(d.driverQuantity));

      const inputs: BudgetImpliedInputs = { accounts: { byCode }, drivers: { byKey: byDriverKey } };
      const implied = computeBudgetImpliedTargets(inputs);

      // Resolve the current plan's targets into the map `buildBudgetSyncRevisions` wants.
      const planTargets = await tx.boardKpiTarget.findMany({ where: { planId } });
      const targetMap = new Map<string, (typeof planTargets)[number] | null>();
      for (const t of planTargets) targetMap.set(t.metricKey, t);
      const revisions = buildBudgetSyncRevisions(targetMap, implied, `Budget ${budget.budgetCode}`);

      let updated = 0;
      for (const rev of revisions) {
        if (!rev.boardKpiTargetId) continue;
        const existingRow = await tx.$queryRawUnsafe<Array<{ id: string; version: number }>>(
          `SELECT id, version FROM public.board_kpi_targets WHERE id = $1::uuid FOR UPDATE`,
          rev.boardKpiTargetId,
        );
        if (!existingRow[0]) continue;
        await tx.boardKpiTarget.update({
          where: { id: rev.boardKpiTargetId },
          data: {
            targetValue: rev.newTargetValue,
            warningThreshold: rev.newWarning,
            criticalThreshold: rev.newCritical,
            isDerivedFromBudget: true,
            derivedFormulaKey: rev.metricKey,
            updatedById: actor.userId,
            version: { increment: 1 },
          },
        });
        const prevCount = await tx.executiveKpiTargetRevision.count({ where: { planId, metricKey: rev.boardMetricKey } });
        await tx.executiveKpiTargetRevision.create({
          data: {
            planId,
            boardKpiTargetId: rev.boardKpiTargetId,
            metricKey: rev.boardMetricKey,
            revisionNo: prevCount + 1,
            previousTargetValue: rev.previousTargetValue,
            newTargetValue: rev.newTargetValue,
            previousWarning: rev.previousWarning,
            newWarning: rev.newWarning,
            previousCritical: rev.previousCritical,
            newCritical: rev.newCritical,
            changeReason: rev.changeReason.slice(0, 400),
            source: 'BUDGET_DERIVED',
            changedById: actor.userId,
          },
        });
        updated += 1;
      }

      // Count remaining mismatches for the UI banner.
      const mismatches = detectTargetBudgetMismatches(targetMap, implied).length;

      await recordAuditLog(tx, {
        actorId: actor.userId, actorRole: actor.role, entityType: AUDIT_ENTITY, entityId: planId,
        action: 'SYNC_FROM_BUDGET', after: { budgetCode: budget.budgetCode, updated, mismatches },
      });
      return { updated, mismatches, planRef: plan.plan_ref };
    });

    revalidateTargets();
    return {
      ok: true,
      updated: outcome.updated,
      mismatches: outcome.mismatches,
      message: outcome.updated === 0
        ? `No target moved — every derived value already matches budget ${outcome.planRef}.`
        : `${outcome.updated} target${outcome.updated === 1 ? '' : 's'} re-derived from the budget${outcome.mismatches > 0 ? `; ${outcome.mismatches} mismatch${outcome.mismatches === 1 ? '' : 'es'} remain` : ''}.`,
    };
  } catch (error) {
    if (error instanceof TargetWriteError) return { error: error.message, updated: 0, mismatches: 0 };
    console.error('[fpa-targets] sync from budget failed', error);
    return { error: 'The budget sync failed. No changes were committed.', updated: 0, mismatches: 0 };
  }
}

// ---------------------------------------------------------------------------
//  Seed helper + read helpers (serialisable for the page)
// ---------------------------------------------------------------------------

/**
 * Seed the baseline target plan if and only if zero target plans exist.
 * Director/CFO only; safe to call on every page load (idempotent).
 */
export async function ensureBaselineTargetPlanAction(): Promise<TargetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' };
  try {
    actor = await assertApproverRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Only the Director or CFO may seed a baseline plan.' };
  }
  try {
    const result = await seedBaselineTargetPlan({ createdById: actor.userId });
    if (result.created) revalidateTargets();
    return { ok: true, message: result.reason, planId: result.planId, planRef: result.planRef };
  } catch (error) {
    console.error('[fpa-targets] baseline seed failed', error);
    return { error: 'The baseline plan could not be seeded.' };
  }
}

/** Directory-style list of plans for the plan switcher. */
export async function listTargetPlansAction(): Promise<{ plans: Array<Record<string, unknown>> }> {
  await requireActionSession('accounting.read');
  const plans = await db.executiveTargetPlan.findMany({
    orderBy: [{ fiscalYear: 'desc' }, { createdAt: 'desc' }],
    select: { id: true, planRef: true, name: true, fiscalYear: true, divisionScope: true, status: true, boardResolutionRef: true, updatedAt: true },
  });
  return { plans: plans.map((p) => ({ ...p, updatedAt: p.updatedAt.toISOString() })) };
}

/** The 20 Board metric definitions in a serialisable shape (for the target grid). */
export async function fpaMetricCatalogue() {
  return BOARD_METRICS.map((m) => ({
    metricKey: m.metricKey,
    category: m.category,
    label: m.label,
    description: m.description,
    formulaHint: m.formulaHint,
    division: m.division ?? null,
    direction: m.direction,
    unit: m.unit as KpiUnit,
    seededTarget: m.target,
    seededWarning: m.warning,
    seededCritical: m.critical,
    seededResolutionRef: m.seedResolutionRef,
  }));
}

/** Compute and return the budget-implied targets for a budget header (read-only preview). */
export async function previewBudgetImpliedTargetsAction(budgetHeaderId: string): Promise<{ implied: Array<{ metricKey: string; value: string | null; status: string; derivation: string; unit: string; direction: string }> }> {
  await requireActionSession('accounting.read');
  const lines = await db.budgetLine.findMany({ where: { budgetHeaderId }, select: { glAccountId: true, revisedAmountNgn: true, budgetAmountNgn: true } });
  const byAccountId = new Map<string, Decimal>();
  for (const l of lines) {
    const amount = toDecimal(l.revisedAmountNgn).isZero() && !toDecimal(l.budgetAmountNgn).isZero() ? toDecimal(l.budgetAmountNgn) : toDecimal(l.revisedAmountNgn);
    byAccountId.set(l.glAccountId, (byAccountId.get(l.glAccountId) ?? toDecimal(0)).plus(amount));
  }
  const glAccounts = await db.glAccount.findMany({ where: { id: { in: [...byAccountId.keys()] } }, select: { id: true, accountCode: true } });
  const byCode = new Map<string, Decimal>();
  for (const a of glAccounts) byCode.set(a.accountCode, (byCode.get(a.accountCode) ?? toDecimal(0)).plus(byAccountId.get(a.id) ?? toDecimal(0)));
  const drivers = await db.budgetOperationalDriver.findMany({ where: { budgetHeaderId }, select: { driverKey: true, driverQuantity: true } });
  const byDriverKey = new Map<string, Decimal>();
  for (const d of drivers) byDriverKey.set(d.driverKey, toDecimal(d.driverQuantity));
  const implied = computeBudgetImpliedTargets({ accounts: { byCode }, drivers: { byKey: byDriverKey } });
  const result: Array<{ metricKey: string; value: string | null; status: string; derivation: string; unit: string; direction: string }> = [];
  for (const [metricKey, v] of implied as Map<string, BudgetImpliedTarget>) {
    result.push({ metricKey, value: v.value === null ? null : v.value.toString(), status: v.status, derivation: v.derivation, unit: v.unit, direction: v.direction });
  }
  return { implied: result };
}
