/**
 * ============================================================================
 *  FARM ACTION SCOPE — server-side site check for every farm mutation
 * ---------------------------------------------------------------------------
 *  `resolveFarmScope()` was only ever called by farm PAGES. The Server Actions
 *  in `actions/farm.ts` checked the PERMISSION (`farm.capture` / `farm.approve`)
 *  but never the SITE, so a manager assigned to Kano could post a pen log, a
 *  gate sale or an egg collection against an Abuja flock simply by putting
 *  Abuja's id in the form. The page that rendered the button hid the row; the
 *  action would still have accepted it.
 *
 *  The check lives here and reads the SITE FROM THE ROW, never from the form:
 *
 *    • a record that carries `farmSiteId`            → that column
 *    • a record that hangs off a flock / house / item → the parent's site
 *    • a create that takes a `farmSiteId`             → the submitted site
 *
 *  DIRECTOR / CFO and a manager with `canViewAllSites` pass untouched, so the
 *  normal workflow is unchanged. A scoped manager acting outside its sites is
 *  refused with a sentence it can act on, not a silent no-op.
 * ============================================================================
 */

import 'server-only';

import { db } from '@/lib/db';
import { resolveFarmScope, scopeIncludes, type FarmScope } from '@/lib/farm-scope';
import type { Role } from '@/lib/rbac';

export class FarmScopeError extends Error {
  constructor(message: string) {
    super(`FORBIDDEN: ${message}`);
    this.name = 'FarmScopeError';
  }
}

const DENIED = 'This record belongs to a farm site you are not assigned to. Ask the Director to add you to that site.';

/** Resolve the caller's scope from a Server Action's minimal session shape. */
export async function farmScopeFor(session: { userId: string; role: Role | string }): Promise<FarmScope> {
  // `resolveFarmScope` reads only `userId` and `role`; the cast narrows the
  // action's bare actor object to the full Session it is typed against.
  return resolveFarmScope(session as Parameters<typeof resolveFarmScope>[0]);
}

/** Assert the caller may act on a specific farm site. */
export async function assertFarmSiteAccess(
  session: { userId: string; role: Role | string },
  farmSiteId: string | null | undefined,
): Promise<void> {
  if (!farmSiteId) return;
  const scope = await farmScopeFor(session);
  if (!scopeIncludes(scope, farmSiteId)) throw new FarmScopeError(DENIED);
}

/** Assert the caller may act on the site a flock batch belongs to. */
export async function assertFlockAccess(
  session: { userId: string; role: Role | string },
  flockBatchId: string | null | undefined,
): Promise<void> {
  if (!flockBatchId) return;
  const flock = await db.flockBatch.findUnique({ where: { id: flockBatchId }, select: { farmSiteId: true } });
  if (!flock) throw new FarmScopeError('That flock batch no longer exists.');
  await assertFarmSiteAccess(session, flock.farmSiteId);
}

/** Assert the caller may act on the site a pen log was recorded for. */
export async function assertPenLogAccess(
  session: { userId: string; role: Role | string },
  logId: string | null | undefined,
): Promise<void> {
  if (!logId) return;
  const log = await db.dailyFlockLog.findUnique({
    where: { id: logId },
    select: { flockBatch: { select: { farmSiteId: true } } },
  });
  if (!log) throw new FarmScopeError('That pen log no longer exists.');
  await assertFarmSiteAccess(session, log.flockBatch.farmSiteId);
}

/** Assert the caller may act on the site an input item belongs to. */
export async function assertInputItemAccess(
  session: { userId: string; role: Role | string },
  itemId: string | null | undefined,
): Promise<void> {
  if (!itemId) return;
  const item = await db.farmInputItem.findUnique({ where: { id: itemId }, select: { farmSiteId: true } });
  if (!item) throw new FarmScopeError('That input item no longer exists.');
  await assertFarmSiteAccess(session, item.farmSiteId);
}

/**
 * Assert the caller may act on an input transaction. The transaction has no
 * site column of its own: the site is the item's, or — when the transaction
 * names a flock — the flock's.
 */
export async function assertInputTxAccess(
  session: { userId: string; role: Role | string },
  txId: string | null | undefined,
): Promise<void> {
  if (!txId) return;
  const tx = await db.farmInputTransaction.findUnique({
    where: { id: txId },
    select: { item: { select: { farmSiteId: true } }, flockBatch: { select: { farmSiteId: true } } },
  });
  if (!tx) throw new FarmScopeError('That input transaction no longer exists.');
  await assertFarmSiteAccess(session, tx.flockBatch?.farmSiteId ?? tx.item.farmSiteId);
}

/** Assert the caller may act on the site a feed milling run belongs to. */
export async function assertMillingRunAccess(
  session: { userId: string; role: Role | string },
  runId: string | null | undefined,
): Promise<void> {
  if (!runId) return;
  const run = await db.feedMillingRun.findUnique({ where: { id: runId }, select: { farmSiteId: true } });
  if (!run) throw new FarmScopeError('That feed milling run no longer exists.');
  await assertFarmSiteAccess(session, run.farmSiteId);
}
