'use server';

import { CRUD_SPECS, type CrudEntity } from '@/lib/crud/spec';
import { permissionFor, retireRecord, updateRecord } from '@/lib/crud/service';
import { requireActionSession } from '@/lib/session';

type ActionState = { error?: string; ok?: boolean; message?: string };

const isEntity = (value: string): value is CrudEntity => Object.hasOwn(CRUD_SPECS, value);

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : 'The change could not be saved.';
  // Constraint and lock errors keep their identity; everything else stays generic.
  if (/^(FORBIDDEN|UNAUTHENTICATED|PASSWORD_CHANGE_REQUIRED)/.test(message)) return message;
  if (/^[A-Z_]+:/.test(message)) return message;
  if (/(required|must be|invalid value|Locked in|needs a disposal|only .* can be cancelled|No changes)/i.test(message)) return message;
  if (/Unique constraint/i.test(message)) return 'That value is already used by another record.';
  return 'The change could not be saved.';
}

export async function updateRecordAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const entity = String(formData.get('entity') ?? '');
  const id = String(formData.get('id') ?? '');
  if (!isEntity(entity) || !id) return { error: 'Invalid record reference.' };
  try {
    const session = await requireActionSession(permissionFor(entity));
    return await updateRecord(entity, id, formData, session);
  } catch (error) {
    return { error: describe(error) };
  }
}

export async function setRecordActiveAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const entity = String(formData.get('entity') ?? '');
  const id = String(formData.get('id') ?? '');
  const direction = String(formData.get('direction') ?? 'deactivate');
  if (!isEntity(entity) || !id) return { error: 'Invalid record reference.' };
  if (direction !== 'deactivate' && direction !== 'reactivate') return { error: 'Invalid direction.' };
  try {
    const session = await requireActionSession(permissionFor(entity));
    return await retireRecord(entity, id, direction, session);
  } catch (error) {
    return { error: describe(error) };
  }
}

/* ---------------------------------------------------------------------------
 * Creates for the two ledgers that had no capture form: a bank account and an
 * export container. The other nine entities already capture through their own
 * purpose-built drawers (PO, dispatch, stock purchase, advance, receipt, waste
 * sale, fixed asset, supplier, customer).
 * ------------------------------------------------------------------------- */

export async function createBankAccountAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const session = await requireActionSession('banks.write');
    const { db } = await import('@/lib/db');
    const { recordAuditLog } = await import('@/services/audit-service');
    const { revalidatePath } = await import('next/cache');

    const bankName = String(formData.get('bankName') ?? '').trim();
    const accountName = String(formData.get('accountName') ?? '').trim();
    const accountNumber = String(formData.get('accountNumber') ?? '').trim();
    const currency = String(formData.get('currency') ?? 'NGN');
    if (!bankName || !accountName || !accountNumber) return { error: 'Bank name, account name and number are required.' };
    if (currency !== 'NGN' && currency !== 'USD') return { error: 'Currency must be NGN or USD.' };

    const created = await db.$transaction(async (tx) => {
      const account = await tx.bankAccount.create({
        data: {
          bankName,
          accountName,
          accountNumber,
          currency,
          swiftCode: String(formData.get('swiftCode') ?? '').trim() || null,
          sortCode: String(formData.get('sortCode') ?? '').trim() || null,
          intermediaryBank: String(formData.get('intermediaryBank') ?? '').trim() || null,
          notes: String(formData.get('notes') ?? '').trim() || null,
        },
      });
      await recordAuditLog(tx, {
        actorId: session.userId,
        actorRole: session.role as never,
        entityType: 'BANK_ACCOUNT',
        entityId: account.id,
        action: 'CREATE',
        after: { bankName, accountName, currency },
      });
      return account;
    });

    revalidatePath('/treasury/banks');
    revalidatePath('/dashboard/liquidity');
    return { ok: true, message: `${created.bankName} added.` };
  } catch (error) {
    return { error: describe(error) };
  }
}

export async function createExportContainerAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const session = await requireActionSession('dispatches.capture');
    const { db } = await import('@/lib/db');
    const { money, toDecimal } = await import('@/lib/money');
    const { recordAuditLog } = await import('@/services/audit-service');
    const { revalidatePath } = await import('next/cache');

    const containerNo = String(formData.get('containerNo') ?? '').trim();
    const productId = String(formData.get('productId') ?? '').trim();
    const customerId = String(formData.get('customerId') ?? '').trim();
    const purchaseOrderId = String(formData.get('purchaseOrderId') ?? '').trim();
    const dispatchId = String(formData.get('dispatchId') ?? '').trim();
    const shipmentDate = String(formData.get('shipmentDate') ?? '').trim();
    const qtyKg = toDecimal(String(formData.get('qtyKg') ?? '0'));
    const usdValue = toDecimal(String(formData.get('usdValue') ?? '0'));
    const fxRate = toDecimal(String(formData.get('fxRate') ?? '0'));

    if (!containerNo) return { error: 'Container number is required.' };
    if (!productId || !customerId) return { error: 'Product and customer are required.' };
    if (!shipmentDate) return { error: 'Shipment date is required.' };
    if (qtyKg.lte(0)) return { error: 'Quantity must be greater than zero.' };
    if (fxRate.lte(0)) return { error: 'The FX rate must be greater than zero.' };

    const created = await db.$transaction(async (tx) => {
      const container = await tx.exportLedger.create({
        data: {
          containerNo,
          productId,
          customerId,
          purchaseOrderId: purchaseOrderId || null,
          dispatchId: dispatchId || null,
          sealNo: String(formData.get('sealNo') ?? '').trim() || null,
          vesselName: String(formData.get('vesselName') ?? '').trim() || null,
          billOfLadingNo: String(formData.get('billOfLadingNo') ?? '').trim() || null,
          portOfLoading: String(formData.get('portOfLoading') ?? '').trim() || 'Lagos, Nigeria',
          portOfDischarge: String(formData.get('portOfDischarge') ?? '').trim() || null,
          qtyKg: qtyKg.toFixed(3),
          usdValue: usdValue.toFixed(2),
          fxRate: fxRate.toFixed(4),
          ngnValue: money(usdValue.times(fxRate)).toFixed(2),
          shipmentDate: new Date(`${shipmentDate}T00:00:00.000Z`),
          notes: String(formData.get('notes') ?? '').trim() || null,
          createdById: session.userId,
        },
      });
      await recordAuditLog(tx, {
        actorId: session.userId,
        actorRole: session.role as never,
        entityType: 'EXPORT_LEDGER',
        entityId: container.id,
        action: 'CREATE',
        after: { containerNo, qtyKg: qtyKg.toFixed(3), usdValue: usdValue.toFixed(2) },
      });
      return container;
    });

    revalidatePath('/logistics/export-ledger');
    return { ok: true, message: `Container ${created.containerNo} registered.` };
  } catch (error) {
    return { error: describe(error) };
  }
}
