/**
 * ============================================================================
 *  FARM APPROVAL QUEUES — one definition, two consumers
 *  ---------------------------------------------------------------------------
 *  The sidebar badge on `/finance/farm-house` and the Approval Centre panel
 *  on that page must count the SAME documents. They did not: the badge counted
 *  every pending pen log while the panel listed only abnormal-mortality logs,
 *  so a Farm Manager's ordinary morning pen log raised a badge that opened onto
 *  an empty queue — the CFO saw "1" and nothing to approve.
 *
 *  Both consumers now read the filters below. Adding a farm document family
 *  means adding it here once.
 * ============================================================================
 */

export interface FarmApprovalQueue {
  /** Stable key used by the pack and the panel. */
  key: string;
  label: string;
  /** Which table the queue is counted from. */
  table:
    | 'flockBatch'
    | 'farmInputTransaction'
    | 'feedMillingRun'
    | 'expense'
    | 'dailyFlockLog'
    | 'dailyEggCollection'
    | 'farmSaleOrder';
  /** The Prisma `where` clause — the single source of what "pending" means. */
  where: Record<string, unknown>;
}

/**
 * Every farm document that waits for a CFO/Director decision.
 *
 * A pen log counts whether or not mortality was abnormal: approval is what
 * posts its journal entry (feed/vet to 5130 or capitalised to 1550), so an
 * ordinary daily log is as blocking as a write-off.
 */
export const FARM_APPROVAL_QUEUES: readonly FarmApprovalQueue[] = [
  { key: 'flockCapitalisation', label: 'Flock / DOC capitalisation', table: 'flockBatch', where: { status: 'PENDING_APPROVAL' } },
  { key: 'inputProcurement', label: 'Feed / grain / vet procurement', table: 'farmInputTransaction', where: { status: 'PENDING' } },
  { key: 'millingRuns', label: 'Feed milling runs', table: 'feedMillingRun', where: { status: 'PENDING' } },
  { key: 'farmExpenses', label: 'Farm house overhead', table: 'expense', where: { division: 'POULTRY_FARM', status: 'PENDING' } },
  { key: 'penLogs', label: 'Daily pen logs', table: 'dailyFlockLog', where: { status: 'PENDING' } },
  { key: 'eggCollections', label: 'Egg collections', table: 'dailyEggCollection', where: { status: 'PENDING' } },
  { key: 'farmSales', label: 'Farm gate sales', table: 'farmSaleOrder', where: { approvalStatus: 'PENDING' } },
] as const;

/**
 * The abnormal-mortality subset of the pen-log queue. Kept separate because it
 * posts a 5140 write-off; it is NOT a queue of its own — it is a filter on the
 * pen-log queue, and counting it as a queue is what hid the ordinary logs.
 */
export const ABNORMAL_MORTALITY_WHERE: Record<string, unknown> = {
  isAbnormalMortality: true,
  status: 'PENDING',
};

/** Sum of the per-queue counts, tolerance-safe against missing keys. */
export function totalPending(counts: Record<string, number>): number {
  return FARM_APPROVAL_QUEUES.reduce((total, queue) => total + (counts[queue.key] ?? 0), 0);
}
