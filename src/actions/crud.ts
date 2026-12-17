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

/* ---------------------------------------------------------------------------
 * Farm master creates — the Director dashboard's "+ New" forms.
 *
 * Farm sites, poultry houses and feed & vet items had no capture form anywhere
 * in the app: the seed script inserted them. The Director asked for CRUD on
 * the dashboard, so the CREATE half of that arrives here, behind `farm.manage`
 * (DIRECTOR and CFO only). Every create is audited; a duplicate code is
 * refused with a readable message rather than a stack trace.
 * ------------------------------------------------------------------------- */

export async function createFarmSiteAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const session = await requireActionSession('farm.manage');
    const { db } = await import('@/lib/db');
    const { recordAuditLog } = await import('@/services/audit-service');
    const { revalidatePath } = await import('next/cache');

    const siteCode = String(formData.get('siteCode') ?? '').trim().toUpperCase();
    const name = String(formData.get('name') ?? '').trim();
    const location = String(formData.get('location') ?? '').trim();
    const imprest = String(formData.get('imprestFloatLimitNgn') ?? '0').trim() || '0';
    if (!siteCode) return { error: 'A site code is required (e.g. FRM-KANO-01).' };
    if (!name) return { error: 'A site name is required.' };
    if (!location) return { error: 'A location is required.' };
    const limit = Number(imprest);
    if (!Number.isFinite(limit) || limit < 0) return { error: 'The imprest float limit must be zero or a positive amount.' };

    const site = await db.$transaction(async (tx) => {
      const existing = await tx.farmSite.findUnique({ where: { siteCode } });
      if (existing) throw new Error(`SITE_CODE_TAKEN: ${siteCode} already exists.`);
      const created = await tx.farmSite.create({
        data: { siteCode, name, location, imprestFloatLimitNgn: limit.toFixed(2) },
      });
      await recordAuditLog(tx, {
        actorId: session.userId,
        actorRole: session.role as never,
        entityType: 'FARM_SITE',
        entityId: created.id,
        action: 'CREATE',
        after: { siteCode, name },
      });
      return created;
    });

    revalidatePath('/farm/records');
    revalidatePath('/farm');
    return { ok: true, message: `Farm site ${site.siteCode} created.` };
  } catch (error) {
    return { error: describe(error) };
  }
}

export async function createPoultryHouseAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const session = await requireActionSession('farm.manage');
    const { db } = await import('@/lib/db');
    const { recordAuditLog } = await import('@/services/audit-service');
    const { revalidatePath } = await import('next/cache');

    const farmSiteId = String(formData.get('farmSiteId') ?? '').trim();
    const houseCode = String(formData.get('houseCode') ?? '').trim().toUpperCase();
    const name = String(formData.get('name') ?? '').trim();
    const houseType = String(formData.get('houseType') ?? '').trim();
    const birdCapacity = Number(formData.get('birdCapacity') ?? 0);
    const notes = String(formData.get('notes') ?? '').trim() || null;

    if (!farmSiteId) return { error: 'Choose the farm site the house stands on.' };
    if (!houseCode) return { error: 'A house code is required (e.g. H-KANO-02).' };
    if (!name) return { error: 'A house name is required.' };
    if (!['BROODER', 'LAYER_PEN', 'BROILER_PEN', 'BREEDER_PEN', 'ISOLATION'].includes(houseType)) {
      return { error: 'House type must be one of: BROODER, LAYER_PEN, BROILER_PEN, BREEDER_PEN, ISOLATION.' };
    }
    if (!Number.isInteger(birdCapacity) || birdCapacity <= 0) return { error: 'Bird capacity must be a positive whole number.' };

    const house = await db.$transaction(async (tx) => {
      const site = await tx.farmSite.findUnique({ where: { id: farmSiteId } });
      if (!site) throw new Error('The farm site does not exist.');
      const duplicate = await tx.poultryHouse.findUnique({ where: { farmSiteId_houseCode: { farmSiteId, houseCode } } });
      if (duplicate) throw new Error(`HOUSE_CODE_TAKEN: ${houseCode} already exists on ${site.siteCode}.`);
      const created = await tx.poultryHouse.create({
        data: { farmSiteId, houseCode, name, houseType: houseType as never, birdCapacity, notes },
      });
      await recordAuditLog(tx, {
        actorId: session.userId,
        actorRole: session.role as never,
        entityType: 'POULTRY_HOUSE',
        entityId: created.id,
        action: 'CREATE',
        after: { houseCode, name, birdCapacity },
      });
      return created;
    });

    revalidatePath('/farm/records');
    revalidatePath('/farm/flocks');
    return { ok: true, message: `Poultry house ${house.houseCode} created.` };
  } catch (error) {
    return { error: describe(error) };
  }
}

export async function createFarmInputItemAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const session = await requireActionSession('farm.manage');
    const { db } = await import('@/lib/db');
    const { recordAuditLog } = await import('@/services/audit-service');
    const { revalidatePath } = await import('next/cache');

    const farmSiteId = String(formData.get('farmSiteId') ?? '').trim();
    const itemCode = String(formData.get('itemCode') ?? '').trim().toUpperCase();
    const name = String(formData.get('name') ?? '').trim();
    const category = String(formData.get('category') ?? '').trim();
    const unitOfMeasure = String(formData.get('unitOfMeasure') ?? '').trim();
    const bagSizeKg = String(formData.get('bagSizeKg') ?? '').trim();
    const reorderLevel = String(formData.get('reorderLevel') ?? '').trim();
    const withdrawal = Number(formData.get('defaultWithdrawalDays') ?? 0);

    if (!farmSiteId) return { error: 'Choose the farm site the store belongs to.' };
    if (!itemCode) return { error: 'An item code is required (e.g. FEED-LAYER-02).' };
    if (!name) return { error: 'An item name is required.' };
    const categories = ['FINISHED_FEED', 'RAW_FEED_INGREDIENT', 'VACCINE', 'MEDICATION', 'DISINFECTANT', 'PACKAGING_CRATES', 'BEDDING_LITTER'];
    if (!categories.includes(category)) return { error: 'Choose a valid input category.' };
    if (!unitOfMeasure) return { error: 'A unit of measure is required.' };
    if (!Number.isFinite(withdrawal) || withdrawal < 0 || !Number.isInteger(withdrawal)) {
      return { error: 'Default withdrawal days must be a whole number of zero or more.' };
    }
    const bag = bagSizeKg ? Number(bagSizeKg) : null;
    if (bag !== null && (!Number.isFinite(bag) || bag < 0)) return { error: 'Bag size must be zero or positive.' };
    const reorder = reorderLevel ? Number(reorderLevel) : null;
    if (reorder !== null && (!Number.isFinite(reorder) || reorder < 0)) return { error: 'Reorder level must be zero or positive.' };

    const item = await db.$transaction(async (tx) => {
      const site = await tx.farmSite.findUnique({ where: { id: farmSiteId } });
      if (!site) throw new Error('The farm site does not exist.');
      const duplicate = await tx.farmInputItem.findUnique({ where: { itemCode } });
      if (duplicate) throw new Error(`ITEM_CODE_TAKEN: ${itemCode} already exists.`);
      const created = await tx.farmInputItem.create({
        data: {
          itemCode,
          farmSiteId,
          name,
          category: category as never,
          unitOfMeasure,
          bagSizeKg: bag === null ? null : bag.toFixed(3),
          reorderLevel: reorder === null ? null : reorder.toFixed(3),
          defaultWithdrawalDays: withdrawal,
        },
      });
      await recordAuditLog(tx, {
        actorId: session.userId,
        actorRole: session.role as never,
        entityType: 'FARM_INPUT_ITEM',
        entityId: created.id,
        action: 'CREATE',
        after: { itemCode, name, category },
      });
      return created;
    });

    revalidatePath('/farm/records');
    revalidatePath('/farm/feed-vet');
    return { ok: true, message: `Farm input item ${item.itemCode} created.` };
  } catch (error) {
    return { error: describe(error) };
  }
}
