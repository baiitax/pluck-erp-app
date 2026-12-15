/**
 * Real PostgreSQL integration tests for the actual server actions.
 * Requires a disposable, migrated database named pluck_concurrency_test on
 * loopback; tests intentionally leave immutable audit records in that DB.
 * Run: TEST_DATABASE_URL=postgresql://user@127.0.0.1:55433/pluck_concurrency_test?sslmode=disable npx vitest run tests/concurrency-locks.test.ts
 * Never run against a preview or production database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

const state = vi.hoisted(() => ({ actorId: '' }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/session', () => ({ requireActionSession: vi.fn(async () => ({ userId: state.actorId, role: 'CFO', mustChangePassword: false })) }));

const url = process.env.TEST_DATABASE_URL;
const enabled = Boolean(url);
let database: typeof import('@/lib/db').db;
let createReceipt: typeof import('@/actions/sales').createCustomerPaymentAction;
let settlePayable: typeof import('@/actions/treasury').settlePayableAction;
let approvePurchase: typeof import('@/actions/procurement').approveStockPurchaseAction;
let position: typeof import('@/services/inventory-engine').getInventoryPosition;
let verifyCount: typeof import('@/actions/factory').verifyStockCountAction;
let postReconciliation: typeof import('@/actions/factory').postReconciliationAction;
let poId = ''; let payableId = ''; let stockId = ''; let productId = ''; let bankId = '';

function form(values: Record<string, string>): FormData {
  const f = new FormData();
  for (const [key, value] of Object.entries(values)) f.set(key, value);
  return f;
}

describe.skipIf(!enabled)('real PostgreSQL concurrency: transactional server actions', () => {
  beforeAll(async () => {
    if (process.env.NODE_ENV === 'production') throw new Error('Production concurrency tests forbidden.');
    const parsed = new URL(url!);
    if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname) || parsed.pathname !== '/pluck_concurrency_test') throw new Error('TEST_DATABASE_URL must point to loopback and the dedicated pluck_concurrency_test database.');
    process.env.DATABASE_URL = url!;
    process.env.DB_POOL_MAX = '6';
    ({ db: database } = await import('@/lib/db'));
    ({ createCustomerPaymentAction: createReceipt } = await import('@/actions/sales'));
    ({ settlePayableAction: settlePayable } = await import('@/actions/treasury'));
    ({ approveStockPurchaseAction: approvePurchase } = await import('@/actions/procurement'));
    ({ getInventoryPosition: position } = await import('@/services/inventory-engine'));
    ({ verifyStockCountAction: verifyCount, postReconciliationAction: postReconciliation } = await import('@/actions/factory'));
    const tag = randomUUID().slice(0, 8);
    const actor = await database.user.create({ data: { staffCode: `TEST-${tag}`, fullName: 'Concurrency Test', email: `test-${tag}@example.invalid`, passwordHash: 'not-a-login-hash', role: 'CFO' } });
    state.actorId = actor.id;
    const product = await database.product.create({ data: { legacyCode: `TEST-${tag}`, name: 'Concurrency Test Product', grade: 'GR_I' } });
    productId = product.id;
    const supplier = await database.supplier.create({ data: { name: `Concurrency Supplier ${tag}` } });
    const customer = await database.customer.create({ data: { buyerName: `Concurrency Customer ${tag}` } });
    const bank = await database.bankAccount.create({ data: { bankName: `Concurrency Bank ${tag}`, accountName: 'Test Account', accountNumber: tag, currency: 'NGN' } });
    bankId = bank.id;
    const po = await database.purchaseOrder.create({ data: { poNumber: `TEST-PO-${tag}`, poDate: new Date('2026-12-14'), customerId: customer.id, productId, qtyKg: '100.000', unitPrice: '1.0000', freightAmount: '0', totalAmount: '100.00', currency: 'NGN', status: 'APPROVED', createdById: actor.id } });
    poId = po.id;
    const payable = await database.corporatePayable.create({ data: { payableRef: `TEST-PAY-${tag}`, creditorName: 'Concurrency Creditor', principalNgn: '100.00', markupNgn: '0', status: 'OUTSTANDING', createdById: actor.id } });
    payableId = payable.id;
    const stock = await database.stockPurchase.create({ data: { stockRef: `TEST-STK-${tag}`, supplierId: supplier.id, productId, qtyKg: '10.000', unitCostNgn: '2.0000', totalNgn: '20.00', purchaseDate: new Date('2026-12-14'), status: 'PENDING', createdById: actor.id } });
    stockId = stock.id;
  }, 30000);

  afterAll(async () => { if (database) await database.$disconnect(); });

  it('uses separate PostgreSQL backend sessions simultaneously', async () => {
    const pids = await Promise.all([0, 1].map(() => database.$transaction(async tx => {
      const rows = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT pg_sleep(0.2)::text AS slept`;
      return rows[0]!.pid;
    })));
    expect(new Set(pids).size).toBe(2);
  }, 15000);

  it('serializes two simultaneous 75% customer receipts', async () => {
    const args = () => form({ purchaseOrderId: poId, bankAccountId: bankId, amount: '75.00', currency: 'NGN', fxRateAtReceipt: '1.0000', receiptDate: '2026-12-14' });
    const results = await Promise.all([createReceipt({}, args()), createReceipt({}, args())]);
    expect(results.filter(r => r.ok)).toHaveLength(1);
    expect(results.filter(r => r.error?.includes('OVERPAYMENT'))).toHaveLength(1);
    const po = await database.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { customerPayments: true } });
    expect(po.customerPayments).toHaveLength(1);
    expect(po.customerPayments[0]!.amount.toFixed(2)).toBe('75.00');
    expect(po.paymentStatus).toBe('PARTIALLY_PAID');
    expect(await database.auditLog.count({ where: { entityType: 'CUSTOMER_PAYMENT', entityId: po.customerPayments[0]!.id, action: 'CREATE' } })).toBe(1);
    expect(await database.auditLog.count({ where: { entityType: 'CUSTOMER_PAYMENT', actorId: state.actorId, action: 'CREATE' } })).toBe(1);
  }, 15000);

  it('serializes two simultaneous 75% corporate settlements', async () => {
    const args = () => form({ corporatePayableId: payableId, bankAccountId: bankId, amountNgn: '75.00', settlementDate: '2026-12-14' });
    const results = await Promise.all([settlePayable({}, args()), settlePayable({}, args())]);
    expect(results.filter(r => r.ok)).toHaveLength(1);
    expect(results.filter(r => r.error?.includes('exceeds outstanding'))).toHaveLength(1);
    const payable = await database.corporatePayable.findUniqueOrThrow({ where: { id: payableId }, include: { settlements: true } });
    expect(payable.settlements).toHaveLength(1);
    expect(payable.settlements[0]!.amountNgn.toFixed(2)).toBe('75.00');
    expect(payable.status).toBe('PARTIALLY_SETTLED');
    expect(await database.auditLog.count({ where: { entityType: 'PAYABLE_SETTLEMENT', entityId: payable.settlements[0]!.id, action: 'CREATE' } })).toBe(1);
    expect(await database.auditLog.count({ where: { entityType: 'PAYABLE_SETTLEMENT', actorId: state.actorId, action: 'CREATE' } })).toBe(1);
  }, 15000);

  it('concurrent stock approval is idempotent in inventory and audit', async () => {
    const args = () => form({ id: stockId, decision: 'APPROVED' });
    await Promise.all([approvePurchase(args()), approvePurchase(args())]);
    const purchase = await database.stockPurchase.findUniqueOrThrow({ where: { id: stockId } });
    expect(purchase.status).toBe('APPROVED');
    expect(await database.auditLog.count({ where: { entityType: 'STOCK_PURCHASE', entityId: stockId, action: 'APPROVE' } })).toBe(1);
    const stock = await position(new Date('2026-01-01T00:00:00.000Z'), new Date('2027-01-01T00:00:00.000Z'));
    expect(stock.products.find(p => p.productId === productId)?.rawClosingKg.toFixed(3)).toBe('10.000');
  }, 15000);
  it('serializes stock count verification and audits it once', async () => {
    const tag = randomUUID().slice(0, 8);
    const count = await database.stockCount.create({ data: { countRef: `TEST-COUNT-${tag}`, productId, stage: 'RAW', countDate: new Date('2026-12-14'), systemQtyKg: '10.000', countedQtyKg: '9.000', varianceKg: '-1.000', status: 'SUBMITTED', countedById: state.actorId } });
    await Promise.all([verifyCount(form({ id: count.id })), verifyCount(form({ id: count.id }))]);
    expect((await database.stockCount.findUniqueOrThrow({ where: { id: count.id } })).status).toBe('VERIFIED');
    expect(await database.auditLog.count({ where: { entityType: 'STOCK_COUNT', entityId: count.id, action: 'VERIFY' } })).toBe(1);
  }, 15000);

  it('serializes competing reconciliation decisions and records one transition', async () => {
    const tag = randomUUID().slice(0, 8);
    const rec = await database.stockReconciliation.create({ data: { reconciliationRef: `TEST-REC-${tag}`, productId, stage: 'RAW', adjustmentQtyKg: '1.000', reason: 'Synthetic concurrent decision', status: 'PENDING', createdById: state.actorId } });
    await Promise.all([postReconciliation(form({ id: rec.id, decision: 'POSTED' })), postReconciliation(form({ id: rec.id, decision: 'REJECTED' }))]);
    const result = await database.stockReconciliation.findUniqueOrThrow({ where: { id: rec.id } });
    expect(['POSTED', 'REJECTED']).toContain(result.status);
    expect(await database.auditLog.count({ where: { entityType: 'STOCK_RECONCILIATION', entityId: rec.id, action: { in: ['POST', 'REJECT'] } } })).toBe(1);
    expect(result.postedAt !== null).toBe(result.status === 'POSTED');
  }, 15000);

});
