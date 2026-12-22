'use server';

/**
 * ============================================================================
 *  BOARD KPI TARGETS — SERVER ACTIONS
 *  ---------------------------------------------------------------------------
 *  Two writes, both DIRECTOR / CFO only:
 *
 *    upsertBoardKpiTargetsBatchAction — save one tab's worth of targets in a
 *        single transaction. Every row is re-read FOR UPDATE, its `version`
 *        is checked against what the drawer sent (a stale tab cannot
 *        silently overwrite a colleague's edit), the thresholds are validated
 *        in the metric's own direction (Zod + the engine's rule) and BOTH the
 *        before and after images plus the Board resolution ref are written to
 *        `audit_logs` in the same transaction.
 *
 *    resetBoardKpiTargetDefaultAction — restore one metric's scope to the
 *        seeded Board default. Also locked, version-checked and audited.
 *
 *  Neither action can delete a row. A reset rewrites the values, it does not
 *  drop the record, so the governance trail keeps its identity.
 * ============================================================================
 */

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { db } from '@/lib/db';
import { requireActionSession } from '@/lib/session';
import { recordAuditLog } from '@/services/audit-service';
import {
  boardMetricDefinition,
  validateThresholdOrder,
  type KpiDirection,
  type KpiUnit,
} from '@/services/analytics/board-targets-engine';
import { BOARD_METRICS } from '@/services/analytics/board-targets-engine';

export interface BoardTargetActionState {
  ok?: boolean;
  error?: string;
  message?: string;
  /** Per-metric issues so the drawer can highlight the offending input. */
  fieldErrors?: Record<string, string>;
  /** Rows the action touched, so the drawer can refresh its version numbers. */
  saved?: Array<{ id: string; metricKey: string; version: number }>;
}

const AUDIT_ENTITY = 'BOARD_KPI_TARGET';

const DECIMAL_INPUT = /^-?\d{1,13}(\.\d{1,4})?$/;

const decimalField = z
  .string()
  .trim()
  .regex(DECIMAL_INPUT, 'Enter a number with at most four decimal places.');

const targetRowSchema = z
  .object({
    id: z.union([z.literal(''), z.string().uuid()]).optional(),
    metricKey: z.string().trim().min(3).max(64),
    label: z.string().trim().min(3).max(120),
    description: z.string().trim().min(3).max(255),
    category: z.enum(['AGRO_EXPORT', 'POULTRY_FARM', 'WORKING_CAPITAL', 'GROUP_FINANCIAL']),
    division: z.enum(['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ']).nullable(),
    farmSiteId: z.union([z.literal(''), z.string().uuid()]).nullable(),
    fiscalYear: z.union([z.literal(''), z.coerce.number().int().min(2000).max(2100)]).nullable(),
    direction: z.enum(['HIGHER_IS_BETTER', 'LOWER_IS_BETTER', 'TARGET_BAND']),
    unit: z.enum(['PERCENT', 'DAYS', 'RATIO', 'MONTHS', 'USD', 'NGN', 'MT']),
    targetValue: decimalField,
    warningThreshold: decimalField,
    criticalThreshold: decimalField,
    bandUpperTarget: z.union([z.literal(''), decimalField]).nullable(),
    boardResolutionRef: z.string().trim().min(3).max(80),
    notes: z.string().trim().max(2_000).nullable().optional(),
    isActive: z.boolean().optional(),
    /** Optimistic-concurrency token. 0 means "expect no row yet". */
    version: z.coerce.number().int().min(0).max(1_000_000),
  })
  .superRefine((row, ctx) => {
    const violations = validateThresholdOrder({
      direction: row.direction as KpiDirection,
      targetValue: row.targetValue,
      warningThreshold: row.warningThreshold,
      criticalThreshold: row.criticalThreshold,
      bandUpperTarget: row.bandUpperTarget === '' || row.bandUpperTarget === null ? null : row.bandUpperTarget,
    });
    for (const v of violations) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [v.field], message: v.message });
    }
    // A site override belongs to the poultry farm — an export target cannot be
    // scoped to a poultry house (0027 enforces the same rule in SQL).
    if (row.farmSiteId && row.division !== 'POULTRY_FARM') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['farmSiteId'],
        message: 'A farm-site override is only valid on a POULTRY_FARM metric.',
      });
    }
  });

const batchSchema = z.object({
  scope: z.object({
    tab: z.enum(['AGRO_EXPORT', 'POULTRY_FARM', 'WORKING_CAPITAL']),
    farmSiteId: z.union([z.literal(''), z.string().uuid()]).nullable().optional(),
    fiscalYear: z.union([z.literal(''), z.coerce.number().int().min(2000).max(2100)]).nullable().optional(),
  }),
  boardResolutionRef: z.string().trim().min(3, 'A Board resolution / memo reference is required.').max(80),
  rows: z.array(targetRowSchema).min(1, 'There is nothing to save.').max(60),
});

export interface UpsertBoardTargetsInput {
  scope: { tab: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'WORKING_CAPITAL'; farmSiteId?: string | null; fiscalYear?: number | null };
  boardResolutionRef: string;
  rows: Array<{
    id?: string;
    metricKey: string;
    label: string;
    description: string;
    category: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'WORKING_CAPITAL' | 'GROUP_FINANCIAL';
    division: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ' | null;
    farmSiteId: string | null;
    fiscalYear: number | null;
    direction: KpiDirection;
    unit: KpiUnit;
    targetValue: string;
    warningThreshold: string;
    criticalThreshold: string;
    bandUpperTarget: string | null;
    boardResolutionRef?: string;
    notes?: string | null;
    isActive?: boolean;
    version: number;
  }>;
}

class BoardTargetWriteError extends Error {
  constructor(message: string, readonly field?: string) {
    super(message);
  }
}

function pathsToRevalidate(): string[] {
  return ['/', '/dashboard', '/dashboard/executive', '/dashboard/liquidity', '/finance/farm-house'];
}

function revalidateAll(): void {
  for (const path of pathsToRevalidate()) revalidatePath(path);
}

async function assertBoardGovernanceRole(): Promise<{ userId: string; role: 'DIRECTOR' | 'CFO' }> {
  const session = await requireActionSession('accounting.read');
  if (session.role !== 'DIRECTOR' && session.role !== 'CFO') {
    throw new BoardTargetWriteError('Only the Director or CFO may change a Board KPI target.');
  }
  return { userId: session.userId, role: session.role };
}

/**
 * Save a tab's worth of Board targets.
 *
 * The whole batch commits or nothing does. Each row is locked (`SELECT …
 * FOR UPDATE`), its `version` compared with the value the drawer loaded, its
 * threshold order re-validated against the metric's direction, and its
 * before/after image written to `audit_logs` alongside the resolution ref.
 */
export async function upsertBoardKpiTargetsBatchAction(input: UpsertBoardTargetsInput): Promise<BoardTargetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' };
  try {
    actor = await assertBoardGovernanceRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Only the Director or CFO may change a Board KPI target.' };
  }

  const parsed = batchSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const rowIndex = typeof issue.path[1] === 'number' ? issue.path[1] : null;
      const field = typeof issue.path[2] === 'string' ? issue.path[2] : typeof issue.path[1] === 'string' ? issue.path[1] : 'form';
      const key = rowIndex === null ? field : `${rowIndex}:${field}`;
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return {
      error: parsed.error.issues[0]?.message ?? 'Invalid Board target input.',
      fieldErrors,
    };
  }

  const { scope, rows } = parsed.data;
  const fiscalYear = scope.fiscalYear === '' || scope.fiscalYear === undefined || scope.fiscalYear === null ? null : scope.fiscalYear;
  const farmSiteId = scope.farmSiteId === '' || scope.farmSiteId === undefined || scope.farmSiteId === null ? null : scope.farmSiteId;
  const saved: Array<{ id: string; metricKey: string; version: number }> = [];

  try {
    await db.$transaction(async (tx) => {
      // Cast the batch into a single lock acquisition — sorted by metric key so
      // two concurrent savers cannot deadlock on opposite row order.
      const ordered = [...rows].sort((a, b) => a.metricKey.localeCompare(b.metricKey));

      for (const row of ordered) {
        const definition = boardMetricDefinition(row.metricKey);
        if (!definition) {
          throw new BoardTargetWriteError(`Unknown Board metric: ${row.metricKey}.`, row.metricKey);
        }
        if (row.farmSiteId && row.division !== 'POULTRY_FARM') {
          throw new BoardTargetWriteError('A farm-site override is only valid on a POULTRY_FARM metric.', `${row.metricKey}:farmSiteId`);
        }

        // Lock any existing row for this exact scope. A row may exist under a
        // different id than the drawer sent (a colleague created it after the
        // drawer loaded) — locking by SCOPE rather than by id is what makes
        // the version check meaningful.
        const locked = await tx.$queryRawUnsafe<
          Array<{ id: string; version: number; metric_key: string }>
        >(
          `SELECT id, version, metric_key
             FROM public.board_kpi_targets
            WHERE metric_key = $1
              AND COALESCE(division::text, 'GROUP') = COALESCE($2::text, 'GROUP')
              AND COALESCE(farm_site_id::text, 'ALL_SITES') = COALESCE($3::text, 'ALL_SITES')
              AND COALESCE(fiscal_year, 0) = COALESCE($4::int, 0)
            FOR UPDATE`,
          row.metricKey,
          row.division,
          row.farmSiteId,
          fiscalYear,
        );

        const existing = locked[0] ?? null;
        const expectedVersion = row.version;
        if (existing && existing.version !== expectedVersion) {
          throw new BoardTargetWriteError(
            `${row.label} was changed by someone else (you have v${expectedVersion}, the table has v${existing.version}). Reload the drawer and apply your edit again.`,
            `${row.metricKey}:version`,
          );
        }
        if (!existing && expectedVersion !== 0) {
          throw new BoardTargetWriteError(
            `${row.label} no longer exists at this scope (it was reset or moved). Reload the drawer.`,
            `${row.metricKey}:version`,
          );
        }

        const before = existing
          ? await tx.boardKpiTarget.findUnique({ where: { id: existing.id } })
          : null;

        const values = {
          category: row.category,
          label: row.label,
          description: row.description,
          direction: row.direction,
          unit: row.unit,
          targetValue: row.targetValue,
          warningThreshold: row.warningThreshold,
          criticalThreshold: row.criticalThreshold,
          bandUpperTarget: row.bandUpperTarget === null || row.bandUpperTarget === '' ? null : row.bandUpperTarget,
          boardResolutionRef: row.boardResolutionRef?.trim() || parsed.data.boardResolutionRef,
          notes: row.notes ?? null,
          isActive: row.isActive ?? true,
          updatedById: actor.userId,
        };

        const after = existing
          ? await tx.boardKpiTarget.update({
              where: { id: existing.id },
              data: { ...values, version: { increment: 1 } },
            })
          : await tx.boardKpiTarget.create({
              data: {
                ...values,
                metricKey: row.metricKey,
                division: row.division,
                farmSiteId: row.farmSiteId,
                fiscalYear,
                version: 1,
              },
            });

        await recordAuditLog(tx, {
          actorId: actor.userId,
          actorRole: actor.role,
          entityType: AUDIT_ENTITY,
          entityId: after.id,
          action: existing ? 'UPDATE' : 'CREATE',
          before,
          after: {
            record: after,
            boardResolutionRef: values.boardResolutionRef,
            scope: { division: row.division, farmSiteId: row.farmSiteId, fiscalYear },
            previousVersion: existing?.version ?? 0,
            nextVersion: after.version,
          },
        });

        saved.push({ id: after.id, metricKey: after.metricKey, version: after.version });
      }
    });
  } catch (error) {
    if (error instanceof BoardTargetWriteError) {
      return { error: error.message, ...(error.field ? { fieldErrors: { [error.field]: error.message } } : {}) };
    }
    const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined;
    if (code === 'P2002') {
      return { error: 'A target already exists at this exact scope. Reload the drawer and try again.' };
    }
    if (code === '23514') {
      return { error: 'The database rejected the threshold order for this target. Check that the thresholds step in the metric’s direction.' };
    }
    console.error('[board-targets] save failed', error);
    return { error: 'The Board targets could not be saved. No changes were committed.' };
  }

  revalidateAll();
  return {
    ok: true,
    message: `${saved.length} Board target${saved.length === 1 ? '' : 's'} saved under ${parsed.data.boardResolutionRef}.`,
    saved,
  };
}

const resetSchema = z.object({
  metricKey: z.string().trim().min(3).max(64),
  division: z.enum(['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ']).nullable(),
  farmSiteId: z.union([z.literal(''), z.string().uuid()]).nullable(),
  fiscalYear: z.union([z.literal(''), z.coerce.number().int().min(2000).max(2100)]).nullable(),
  boardResolutionRef: z.string().trim().min(3).max(80),
  version: z.coerce.number().int().min(0).max(1_000_000),
});

/**
 * Restore one metric at one scope to the seeded Board default.
 *
 * The seeded value is the one in `BOARD_METRICS` — the Board's original
 * resolution. A reset does not delete the row (the audit trail keeps its
 * identity) — it puts the four numbers back and bumps the version.
 */
export async function resetBoardKpiTargetDefaultAction(input: z.input<typeof resetSchema>): Promise<BoardTargetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' };
  try {
    actor = await assertBoardGovernanceRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Only the Director or CFO may change a Board KPI target.' };
  }

  const parsed = resetSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid reset request.' };
  const request = parsed.data;

  const definition = boardMetricDefinition(request.metricKey);
  if (!definition) return { error: `Unknown Board metric: ${request.metricKey}.` };

  const fiscalYear = request.fiscalYear === '' || request.fiscalYear === null ? null : request.fiscalYear;
  const farmSiteId = request.farmSiteId === '' || request.farmSiteId === null ? null : request.farmSiteId;

  let savedRow: { id: string; metricKey: string; version: number } | null = null;

  try {
    await db.$transaction(async (tx) => {
      const locked = await tx.$queryRawUnsafe<Array<{ id: string; version: number }>>(
        `SELECT id, version
           FROM public.board_kpi_targets
          WHERE metric_key = $1
            AND COALESCE(division::text, 'GROUP') = COALESCE($2::text, 'GROUP')
            AND COALESCE(farm_site_id::text, 'ALL_SITES') = COALESCE($3::text, 'ALL_SITES')
            AND COALESCE(fiscal_year, 0) = COALESCE($4::int, 0)
          FOR UPDATE`,
        request.metricKey,
        request.division,
        farmSiteId,
        fiscalYear,
      );
      const existing = locked[0];
      if (!existing) {
        throw new BoardTargetWriteError('There is no saved target at this scope to reset — the seeded default already applies.');
      }
      if (existing.version !== request.version) {
        throw new BoardTargetWriteError(
          `This target was changed by someone else (you have v${request.version}, the table has v${existing.version}). Reload the drawer and reset again.`,
        );
      }

      const before = await tx.boardKpiTarget.findUnique({ where: { id: existing.id } });
      const after = await tx.boardKpiTarget.update({
        where: { id: existing.id },
        data: {
          direction: definition.direction,
          unit: definition.unit,
          targetValue: definition.target,
          warningThreshold: definition.warning,
          criticalThreshold: definition.critical,
          bandUpperTarget: definition.bandUpper ?? null,
          boardResolutionRef: request.boardResolutionRef,
          updatedById: actor.userId,
          version: { increment: 1 },
        },
      });

      await recordAuditLog(tx, {
        actorId: actor.userId,
        actorRole: actor.role,
        entityType: AUDIT_ENTITY,
        entityId: after.id,
        action: 'RESET_DEFAULT',
        before,
        after: {
          record: after,
          boardResolutionRef: request.boardResolutionRef,
          resetTo: {
            direction: definition.direction,
            unit: definition.unit,
            targetValue: definition.target,
            warningThreshold: definition.warning,
            criticalThreshold: definition.critical,
          },
        },
      });

      savedRow = { id: after.id, metricKey: after.metricKey, version: after.version };
    });
  } catch (error) {
    if (error instanceof BoardTargetWriteError) return { error: error.message };
    console.error('[board-targets] reset failed', error);
    return { error: 'The Board target could not be reset. No changes were committed.' };
  }

  revalidateAll();
  return {
    ok: true,
    message: `${definition.label} reset to the seeded Board default.`,
    ...(savedRow ? { saved: [savedRow] } : {}),
  };
}

/**
 * Seed helper exposed to the drawer's first-run experience: a Director opening
 * the drawer on a fresh database should see the 20 Board metrics, not an empty
 * form. Idempotent — it inserts only what is missing, never overwrites an edit.
 */
export async function ensureBoardKpiTargetsSeededAction(): Promise<BoardTargetActionState> {
  let actor: { userId: string; role: 'DIRECTOR' | 'CFO' };
  try {
    actor = await assertBoardGovernanceRole();
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Only the Director or CFO may seed Board targets.' };
  }

  try {
    const { seedBoardKpiTargets } = await import('@/services/analytics/board-targets-engine');
    const result = await seedBoardKpiTargets({ resolutionRef: 'BRD-SEED-0027' });
    if (result.inserted > 0) {
      await db.$transaction(async (tx) => {
        await recordAuditLog(tx, {
          actorId: actor.userId,
          actorRole: actor.role,
          entityType: AUDIT_ENTITY,
          entityId: 'SEED-0027',
          action: 'SEED_DEFAULTS',
          after: { inserted: result.inserted, skipped: result.skipped, metrics: result.metrics },
        });
      });
      revalidateAll();
    }
    return {
      ok: true,
      message: result.inserted === 0
        ? 'The 20 Board metrics are already seeded — nothing was overwritten.'
        : `${result.inserted} Board metric${result.inserted === 1 ? '' : 's'} seeded (${result.skipped} already present, untouched).`,
    };
  } catch (error) {
    console.error('[board-targets] seed failed', error);
    return { error: 'The Board targets could not be seeded.' };
  }
}

/**
 * The 20 metric definitions, in a serialisable shape for the drawer's form.
 * Async because a `'use server'` module may only export async functions.
 */
export async function boardMetricCatalogue() {
  return BOARD_METRICS.map((m) => ({
    metricKey: m.metricKey,
    category: m.category,
    label: m.label,
    description: m.description,
    formulaHint: m.formulaHint,
    division: m.division ?? null,
    direction: m.direction,
    unit: m.unit,
    seededTarget: m.target,
    seededWarning: m.warning,
    seededCritical: m.critical,
    seededResolutionRef: m.seedResolutionRef,
  }));
}
