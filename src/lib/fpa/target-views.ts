/**
 * ============================================================================
 *  FP&A VIEW HELPERS — server-side, serialisable projections
 *  ---------------------------------------------------------------------------
 *  Turns the engine's Decimal-bearing results into plain serialisable shapes
 *  the workbench components can render without importing Decimal on the
 *  client. Nothing here computes a number that the engine did not already
 *  produce — it only formats.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { toDecimal } from '@/lib/money';
import { computeBudgetImpliedTargets, type BudgetImpliedInputs } from '@/services/fpa/executive-target-engine';

export interface ImpliedView {
  metricKey: string;
  value: string | null;
  status: string;
  derivation: string;
  unit: string;
  direction: string;
}

/**
 * Compute the budget-implied targets for a budget header, keyed by the BOARD
 * metric key that `computeBudgetImpliedTargets` governs. Reads the live
 * (revised) budget lines and the operational driver layer, falling back to the
 * original budget amount on a legacy row whose revised field is still zero.
 */
export async function backfillImpliedTargets(budgetHeaderId: string): Promise<Map<string, ImpliedView>> {
  const out = new Map<string, ImpliedView>();
  const lines = await db.budgetLine.findMany({
    where: { budgetHeaderId },
    select: { glAccountId: true, revisedAmountNgn: true, budgetAmountNgn: true },
  });
  if (lines.length === 0) return out;

  const byAccountId = new Map<string, import('@/lib/money').Decimal>();
  for (const l of lines) {
    const original = toDecimal(l.budgetAmountNgn);
    const revised = toDecimal(l.revisedAmountNgn);
    const amount = revised.isZero() && !original.isZero() ? original : revised;
    byAccountId.set(l.glAccountId, (byAccountId.get(l.glAccountId) ?? toDecimal(0)).plus(amount));
  }
  const gls = await db.glAccount.findMany({ where: { id: { in: [...byAccountId.keys()] } }, select: { id: true, accountCode: true } });
  const byCode = new Map<string, import('@/lib/money').Decimal>();
  for (const a of gls) byCode.set(a.accountCode, (byCode.get(a.accountCode) ?? toDecimal(0)).plus(byAccountId.get(a.id) ?? toDecimal(0)));

  const drivers = await db.budgetOperationalDriver.findMany({ where: { budgetHeaderId }, select: { driverKey: true, driverQuantity: true } });
  const byDriverKey = new Map<string, import('@/lib/money').Decimal>();
  for (const d of drivers) byDriverKey.set(d.driverKey, toDecimal(d.driverQuantity));

  const inputs: BudgetImpliedInputs = { accounts: { byCode }, drivers: { byKey: byDriverKey } };
  const implied = computeBudgetImpliedTargets(inputs);

  //  Re-key from the derivation key onto the BOARD metric key so the workbench
  //  can look up the implied value for each target row by its own metricKey.
  const { IMPLIED_TO_BOARD_METRIC } = await import('@/services/fpa/executive-target-engine');
  for (const [key, v] of implied) {
    const boardKey = (IMPLIED_TO_BOARD_METRIC as Record<string, string>)[key] ?? key;
    out.set(boardKey, {
      metricKey: key,
      value: v.value === null ? null : v.value.toString(),
      status: v.status,
      derivation: v.derivation,
      unit: v.unit,
      direction: v.direction,
    });
  }
  return out;
}

/** Format a signed percentage or a dash. */
export function pctOrDash(value: string | null): string {
  if (value === null) return '—';
  return `${value}%`;
}
