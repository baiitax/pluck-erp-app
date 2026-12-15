import 'server-only';
import { db } from '@/lib/db';
import type { Role } from '@/lib/rbac';

/** Fail closed when the blind-count state cannot be established. COUNTED is
 * included because it is also an unfinished count in the current schema. */
export async function operationsBalanceVisibility(role: Role): Promise<'visible' | 'blind' | 'unavailable'> {
  if (role !== 'OPERATIONS_STAFF') return 'visible';
  try {
    const count = await db.stockCount.count({ where: { status: { in: ['DRAFT', 'COUNTED', 'SUBMITTED'] } } });
    return count > 0 ? 'blind' : 'visible';
  } catch {
    return 'unavailable';
  }
}
