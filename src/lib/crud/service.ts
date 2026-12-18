/**
 * ============================================================================
 *  CRUD SERVICE — audited, status-gated updates on the operational ledgers
 *  ---------------------------------------------------------------------------
 *  Server-only. Every write here:
 *
 *    1. re-checks the permission server-side (the UI is never the guard),
 *    2. locks the row (`SELECT … FOR UPDATE`) so two editors cannot interleave,
 *    3. refuses a field the record's status no longer allows,
 *    4. recomputes any derived total from its own inputs, in `Decimal`,
 *    5. writes an `audit_logs` row carrying only the changed fields,
 *    6. revalidates the routes that show the record.
 *
 *  There is no delete. Masters are deactivated, pending documents cancelled,
 *  posted documents must be reversed — see `retirement` in `./spec.ts`.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, toDecimal } from '@/lib/money';
import { can, type Permission } from '@/lib/rbac';
import { recordAuditLog } from '@/services/audit-service';
import { CRUD_SPECS, type CrudEntity, type FieldSpec, editableFields } from './spec';

export type CrudActionState = { error?: string; ok?: boolean; message?: string };

type Session = { userId: string; role: string };

/**
 * Re-check the permission inside the service, not only in `actions/crud.ts`.
 *
 * The action is the only caller today, and it does check — but the check lived
 * one layer up, so any future caller (a cron job, another Server Action, a test
 * helper) could reach `updateRecord`/`retireRecord` with a session that lacks
 * the right. The service is the thing that writes, so the service carries the
 * check.
 */
function assertPermission(entity: CrudEntity, session: Session): void {
  const permission = PERMISSION[entity];
  if (!can(session.role as never, permission)) {
    throw new Error(`FORBIDDEN: ${permission}`);
  }
}

const PERMISSION: Record<CrudEntity, Permission> = {
  supplier: 'suppliers.write',
  customer: 'customers.write',
  product: 'master.write',
  bankAccount: 'banks.write',
  stockPurchase: 'stock.capture',
  supplierAdvance: 'advances.capture',
  purchaseOrder: 'po.capture',
  customerPayment: 'payments.capture',
  dispatch: 'dispatches.capture',
  exportLedger: 'dispatches.capture',
  wasteSale: 'waste.capture',
  fixedAsset: 'assets.write',
  // Poultry farm: masters are managed by the Director/CFO (`farm.manage`);
  // transactional records are corrected by whoever may capture farm data.
  farmSite: 'farm.manage',
  poultryHouse: 'farm.manage',
  farmInputItem: 'farm.manage',
  flockBatch: 'farm.capture',
  dailyFlockLog: 'farm.capture',
  eggCollection: 'farm.capture',
  farmSaleOrder: 'farm.capture',
};

/** Prisma delegate + physical table, for the row lock. */
const MODEL: Record<CrudEntity, { delegate: string; table: string }> = {
  supplier: { delegate: 'supplier', table: 'suppliers' },
  customer: { delegate: 'customer', table: 'customers' },
  product: { delegate: 'product', table: 'products' },
  bankAccount: { delegate: 'bankAccount', table: 'bank_accounts' },
  stockPurchase: { delegate: 'stockPurchase', table: 'stock_purchases' },
  supplierAdvance: { delegate: 'supplierAdvance', table: 'supplier_advances' },
  purchaseOrder: { delegate: 'purchaseOrder', table: 'purchase_orders' },
  customerPayment: { delegate: 'customerPayment', table: 'customer_payments' },
  dispatch: { delegate: 'dispatch', table: 'dispatches' },
  exportLedger: { delegate: 'exportLedger', table: 'export_ledger' },
  wasteSale: { delegate: 'wasteSale', table: 'waste_sales' },
  fixedAsset: { delegate: 'fixedAsset', table: 'fixed_assets' },
  farmSite: { delegate: 'farmSite', table: 'farm_sites' },
  poultryHouse: { delegate: 'poultryHouse', table: 'poultry_houses' },
  farmInputItem: { delegate: 'farmInputItem', table: 'farm_input_items' },
  flockBatch: { delegate: 'flockBatch', table: 'flock_batches' },
  dailyFlockLog: { delegate: 'dailyFlockLog', table: 'daily_flock_logs' },
  eggCollection: { delegate: 'dailyEggCollection', table: 'daily_egg_collections' },
  farmSaleOrder: { delegate: 'farmSaleOrder', table: 'farm_sale_orders' },
};

/**
 * The column that carries the record's lifecycle status. Almost every ledger
 * calls it `status`; a farm gate sale calls it `approval_status`, and a master
 * with no lifecycle at all is ACTIVE/INACTIVE by its `is_active` flag.
 */
const STATUS_FIELD: Partial<Record<CrudEntity, string>> = {
  farmSaleOrder: 'approvalStatus',
};

function statusOf(entity: CrudEntity, record: Record<string, unknown>): string {
  const field = STATUS_FIELD[entity] ?? 'status';
  return String(record[field] ?? (record.isActive === false ? 'INACTIVE' : 'ACTIVE'));
}

/** Routes that must refresh after a write, per entity. */
const REVALIDATE: Record<CrudEntity, string[]> = {
  supplier: ['/suppliers', '/procurement/stock-purchases', '/procurement/supplier-advances'],
  customer: ['/customers', '/sales/purchase-orders'],
  product: ['/inventory/products', '/dashboard/stock', '/'],
  bankAccount: ['/treasury/banks', '/dashboard/liquidity'],
  stockPurchase: ['/procurement/stock-purchases', '/dashboard/stock', '/'],
  supplierAdvance: ['/procurement/supplier-advances', '/dashboard/liquidity'],
  purchaseOrder: ['/sales/purchase-orders', '/sales/approve-po', '/'],
  customerPayment: ['/sales/customer-payments', '/sales/purchase-orders', '/'],
  dispatch: ['/logistics/dispatches', '/dashboard/stock'],
  exportLedger: ['/logistics/export-ledger'],
  wasteSale: ['/sales/waste-sales', '/dashboard/stock'],
  fixedAsset: ['/treasury/fixed-assets', '/reports/closing-year', '/', '/dashboard/executive'],
  farmSite: ['/farm/records', '/farm', '/dashboard/executive', '/'],
  poultryHouse: ['/farm/records', '/farm', '/farm/flocks', '/dashboard/executive'],
  farmInputItem: ['/farm/records', '/farm/feed-vet', '/dashboard/executive'],
  flockBatch: ['/farm/records', '/farm/flocks', '/farm', '/dashboard/executive', '/'],
  dailyFlockLog: ['/farm/records', '/farm/daily-logs', '/farm/daily-report', '/farm', '/dashboard/executive'],
  eggCollection: ['/farm/records', '/farm/eggs', '/farm/daily-report', '/farm', '/dashboard/executive'],
  farmSaleOrder: ['/farm/records', '/farm/sales', '/farm/daily-report', '/farm', '/dashboard/executive', '/'],
};

/**
 * Delegate access is necessarily dynamic; the name comes from a closed map.
 * There is no standalone `delegateFor` any more — every read and write happens
 * inside the transaction, on the transaction's own delegate.
 */
type AnyDelegate = {
  findUniqueOrThrow: (args: { where: { id: string } }) => Promise<Record<string, unknown>>;
  update: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown>;
};

/** A refusal that should reach the operator word for word, not as a rollback. */
class CrudRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CrudRefusal';
  }
}

const BOOLEAN_FIELDS = new Set(['isActive']);

function coerce(field: FieldSpec, raw: string): unknown {
  const value = raw.trim();
  if (field.kind === 'number') {
    if (value === '') {
      if (field.required) throw new Error(`${field.label} is required.`);
      return null;
    }
    const parsed = toDecimal(value);
    if (!parsed.isFinite()) throw new Error(`${field.label} must be a number.`);
    if (field.min !== undefined && parsed.lt(toDecimal(field.min))) throw new Error(`${field.label} must be at least ${field.min}.`);
    return parsed;
  }
  if (field.kind === 'date') {
    if (value === '') return null;
    const date = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime())) throw new Error(`${field.label} must be a valid date.`);
    return date;
  }
  if (field.kind === 'select') {
    if (field.options && value !== '' && !field.options.some((option) => option.value === value)) {
      throw new Error(`${field.label} has an invalid value.`);
    }
    if (BOOLEAN_FIELDS.has(field.name)) return value === 'true';
    return value === '' ? null : value;
  }
  if (value === '') {
    if (field.required) throw new Error(`${field.label} is required.`);
    return null;
  }
  return value;
}

/** Compare two `Decimal`/string/date-ish values for equality. */
const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === null || a === undefined) return b === null || b === undefined;
  if (b === null || b === undefined) return false;
  if (a instanceof Date || b instanceof Date) {
    const left = a instanceof Date ? a.getTime() : new Date(String(a)).getTime();
    const right = b instanceof Date ? b.getTime() : new Date(String(b)).getTime();
    return left === right;
  }
  if (a instanceof Decimal || b instanceof Decimal) return toDecimal(a as Decimal).eq(toDecimal(b as Decimal));
  if (typeof a === 'boolean' || typeof b === 'boolean') return Boolean(a) === Boolean(b);
  return String(a) === String(b);
};

/**
 * Derived totals, recomputed from their own inputs so a header can never drift
 * from its arithmetic:
 *   stock purchase  total_ngn      = qty_kg × unit_cost_ngn
 *   purchase order  total_amount   = qty_kg × unit_price + freight
 *   waste sale      total_amount   = qty_kg × unit_price_ngn
 *   export ledger   ngn_value      = usd_value × fx_rate
 */
function recompute(entity: CrudEntity, merged: Record<string, unknown>, changed: Record<string, unknown>): void {
  const get = (key: string) => merged[key];

  if (entity === 'stockPurchase') {
    const qty = get('qtyKg');
    const unit = get('unitCostNgn');
    if (qty !== undefined && unit !== undefined && qty !== null && unit !== null) {
      changed.totalNgn = money(toDecimal(qty as Decimal).times(toDecimal(unit as Decimal)));
    }
  }

  if (entity === 'purchaseOrder') {
    const qty = get('qtyKg');
    const unit = get('unitPrice');
    const freight = get('freightAmount') ?? 0;
    if (qty !== undefined && unit !== undefined && qty !== null && unit !== null) {
      changed.totalAmount = money(
        toDecimal(qty as Decimal).times(toDecimal(unit as Decimal)).plus(toDecimal(freight as Decimal)),
      );
    }
  }

  if (entity === 'wasteSale') {
    const qty = get('qtyKg');
    const unit = get('unitPriceNgn');
    if (qty !== undefined && unit !== undefined && qty !== null && unit !== null) {
      changed.totalAmountNgn = money(toDecimal(qty as Decimal).times(toDecimal(unit as Decimal)));
    }
  }

  if (entity === 'exportLedger') {
    const usd = get('usdValue');
    const fx = get('fxRate');
    if (usd !== undefined && fx !== undefined && usd !== null && fx !== null) {
      changed.ngnValue = money(toDecimal(usd as Decimal).times(toDecimal(fx as Decimal)));
    }
  }

  // Fixed-asset revaluation: NBV = cost − accumulated depreciation − impairment,
  // recomputed whenever any of the three moves. The database CHECK enforces the
  // same identity and NBV ≥ 0, so a revaluation that would breach it raises
  // rather than silently writing a negative book value.
  if (entity === 'fixedAsset') {
    const cost = get('acquisitionCostNgn');
    const dep = get('accumulatedDepreciationNgn') ?? 0;
    const imp = get('impairmentNgn') ?? 0;
    if (cost !== undefined && cost !== null) {
      const costD = toDecimal(cost as Decimal);
      const depD = toDecimal(dep as Decimal);
      const impD = toDecimal(imp as Decimal);
      const nbv = costD.minus(depD).minus(impD);
      if (nbv.lt(0)) {
        throw new Error('Depreciation + impairment cannot exceed the acquisition cost — net book value would be negative.');
      }
      changed.netBookValueNgn = money(nbv);
    }
  }
}

export async function updateRecord(
  entity: CrudEntity,
  id: string,
  formData: FormData,
  session: Session,
): Promise<CrudActionState> {
  assertPermission(entity, session);
  const spec = CRUD_SPECS[entity];

  // READ INSIDE THE LOCK.
  //
  // The row used to be read before the transaction opened, then locked, then
  // written — a check-then-act with a window in the middle. Two editors (or an
  // editor and an approver) could both read `status = PENDING`, both compute a
  // permitted-field set against it, and the second would write fields that the
  // first had already frozen by moving the record to POSTED. Every decision
  // that depends on the row — its status, its editable fields, the before
  // image, the recomputed totals — is now taken against the row as it stands
  // under `FOR UPDATE`, inside the same transaction as the write.
  const outcome = await db.$transaction(async (tx) => {
    const table = MODEL[entity].table;
    await tx.$queryRawUnsafe(`SELECT id FROM public.${table} WHERE id = $1::uuid FOR UPDATE`, id);
    const delegate = (tx as unknown as Record<string, { findUniqueOrThrow: AnyDelegate['findUniqueOrThrow']; update: AnyDelegate['update'] }>)[MODEL[entity].delegate]!;
    const record = await delegate.findUniqueOrThrow({ where: { id } });
    const status = statusOf(entity, record);

    const permitted = editableFields(entity, status);
    const submitted = spec.fields.filter((field) => formData.has(field.name));
    const refused = submitted.filter((field) => !permitted.includes(field));

    const changed: Record<string, unknown> = {};
    for (const field of submitted) {
      if (!permitted.includes(field)) continue;
      const next = coerce(field, String(formData.get(field.name) ?? ''));
      if (!sameValue(record[field.name], next)) changed[field.name] = next;
    }

    if (refused.length > 0 && Object.keys(changed).length === 0) {
      // Thrown so the transaction rolls back rather than committing a no-op
      // write, and so the operator gets the sentence word for word.
      throw new CrudRefusal(
        `Locked in ${status}: ${refused.map((field) => field.label).join(', ')} can no longer be edited. Reverse the document instead.`,
      );
    }
    if (Object.keys(changed).length === 0) {
      return 0;
    }

    // A disposed asset must carry the evidence.
    const merged = { ...record, ...changed };
    if (entity === 'fixedAsset' && merged.status === 'DISPOSED' && !merged.disposalDate) {
      throw new CrudRefusal('A disposal needs a disposal date and the proceeds received.');
    }

    recompute(entity, merged, changed);

    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(changed)) {
      before[key] = record[key] instanceof Date ? (record[key] as Date).toISOString() : String(record[key] ?? '');
      after[key] = value instanceof Date ? value.toISOString() : String(value ?? '');
    }

    await delegate.update({ where: { id }, data: changed });
    await recordAuditLog(tx, {
      actorId: session.userId,
      actorRole: session.role as never,
      entityType: spec.auditType,
      entityId: id,
      action: 'UPDATE',
      before,
      after,
    });
    return Object.keys(changed).length;
  });

  if (outcome === 0) return { ok: true, message: 'No changes to save.' };

  const { revalidatePath } = await import('next/cache');
  for (const path of REVALIDATE[entity]) revalidatePath(path);

  return { ok: true, message: `${spec.label} updated — ${outcome} field(s) logged to the audit trail.` };
}

export async function retireRecord(
  entity: CrudEntity,
  id: string,
  direction: 'deactivate' | 'reactivate',
  session: Session,
): Promise<CrudActionState> {
  assertPermission(entity, session);
  const spec = CRUD_SPECS[entity];
  const retirement = spec.retirement;
  if (retirement.kind === 'none') return { error: retirement.reason };

  // Same lock-then-read discipline as `updateRecord`: the status the retirement
  // rule is tested against must be the status under `FOR UPDATE`, or an
  // approval landing between the read and the write would let a POSTED (and
  // irreversible) document be cancelled.
  await db.$transaction(async (tx) => {
    const table = MODEL[entity].table;
    await tx.$queryRawUnsafe(`SELECT id FROM public.${table} WHERE id = $1::uuid FOR UPDATE`, id);
    const delegate = (tx as unknown as Record<string, { findUniqueOrThrow: AnyDelegate['findUniqueOrThrow']; update: AnyDelegate['update'] }>)[MODEL[entity].delegate]!;
    const record = await delegate.findUniqueOrThrow({ where: { id } });

    const data: Record<string, unknown> = {};
    let action: string;

    if (retirement.kind === 'flag') {
      if (direction === 'reactivate') {
        data.isActive = true;
        action = 'REACTIVATE';
      } else {
        data.isActive = false;
        action = 'DEACTIVATE';
      }
    } else {
      const status = String(record[retirement.field] ?? '');
      if (!retirement.from.includes(status)) {
        throw new CrudRefusal(
          `${spec.label} is ${status} — only ${retirement.from.join(', ')} records can be cancelled. Posted records must be reversed, not removed.`,
        );
      }
      data[retirement.field] = retirement.value;
      action = 'CANCEL';
    }

    await delegate.update({ where: { id }, data });
    await recordAuditLog(tx, {
      actorId: session.userId,
      actorRole: session.role as never,
      entityType: spec.auditType,
      entityId: id,
      action,
      before: { status: statusOf(entity, record), isActive: Boolean(record.isActive) },
      after: data,
    });
  });

  const { revalidatePath } = await import('next/cache');
  for (const path of REVALIDATE[entity]) revalidatePath(path);

  return {
    ok: true,
    message: direction === 'reactivate' ? `${spec.label} reactivated.` : `${spec.label} retired — the record is kept, nothing was deleted.`,
  };
}

export function permissionFor(entity: CrudEntity): Permission {
  return PERMISSION[entity];
}
