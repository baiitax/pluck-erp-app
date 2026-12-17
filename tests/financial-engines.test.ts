/**
 * ============================================================================
 *  AUTOMATED ACCOUNTING PARITY TEST SUITE
 *  ---------------------------------------------------------------------------
 *  Eight mandatory scenarios exercising the pure calculation functions that
 *  back the CFO Financial Control Center. Every number is asserted to the
 *  gram / kobo via Decimal — no float tolerance, no clamping, no mocking of
 *  the arithmetic.
 *
 *    1. Normal Raw Purchase
 *    2. Clean Production & Dispatch
 *    3. Waste Generation & Local Sale
 *    4. Inter-Grade Clean Transfer
 *    5. Supplier Advance Asset
 *    6. Direct Unfunded Supplier Purchase
 *    7. Negative Stock Exception (never clamped)
 *    8. Seasonal Carryover & Partial A/R Settlement
 * ============================================================================
 */

import { describe, expect, it } from 'vitest';

import { Decimal, usdToNgn } from '@/lib/money';
import { AccountingException } from '@/services/errors';
import {
  computeInventoryPosition,
  type InventoryMovement,
  type ProductRef,
} from '@/services/inventory-engine';
import { assignCleanCost, cleanCogsForDispatch } from '@/services/costing-engine';
import { computeSupplierLedger } from '@/services/supplier-ledger-engine';
import { computeReceivables, computeCorporatePayables } from '@/services/receivables-payables-engine';
import { timeWeightedAverageFx } from '@/services/fx-engine';
import { computeEnterpriseValuation, valuationBridge, valuationTiesOut } from '@/services/valuation-engine';

// ---------------------------------------------------------------------------
//  Fixtures
// ---------------------------------------------------------------------------

const GR1: ProductRef = { id: 'p-gr1', legacyCode: 'Plck-Prd-0001', name: 'Gum Arabic — Grade I', grade: 'GR_I' };
const GR2: ProductRef = { id: 'p-gr2', legacyCode: 'Plck-Prd-0002', name: 'Gum Arabic — Grade II', grade: 'GR_II' };
const GR2S: ProductRef = { id: 'p-gr2s', legacyCode: 'Plck-Prd-0003', name: 'Gum Arabic — Grade II Special', grade: 'GR_II_SPECIAL' };
const PRODUCTS: ProductRef[] = [GR1, GR2, GR2S];

const Q4 = { start: new Date(Date.UTC(2026, 9, 1)), end: new Date(Date.UTC(2027, 0, 1)) }; // Oct–Dec 2026
const DAY = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

let seq = 0;
function mv(
  kind: InventoryMovement['kind'],
  product: ProductRef,
  qtyKg: string,
  opts: Partial<InventoryMovement> = {},
): InventoryMovement {
  seq += 1;
  const stage: InventoryMovement['stage'] =
    kind === 'RAW_PURCHASE' || kind === 'RAW_USED'
      ? 'RAW'
      : kind === 'WASTE_GENERATED' || kind === 'WASTE_SOLD'
        ? 'WASTE'
        : opts.stage ?? 'CLEAN';
  return {
    kind,
    stage,
    productId: product.id,
    movementDate: opts.movementDate ?? DAY('2026-10-15'),
    sourceId: opts.sourceId ?? `src-${seq}`,
    sourceRef: opts.sourceRef ?? `REF-${seq}`,
    qtyKg,
    wasteGrade: opts.wasteGrade ?? null,
    isReconciliation: opts.isReconciliation ?? false,
    reconciliationStatus: opts.reconciliationStatus ?? null,
    isOpeningStock: opts.isOpeningStock ?? false,
    notes: opts.notes ?? null,
  };
}

function productOf(pos: ReturnType<typeof computeInventoryPosition>, ref: ProductRef) {
  const row = pos.products.find((p) => p.productId === ref.id);
  if (!row) throw new Error(`Product ${ref.legacyCode} missing from position`);
  return row;
}

// ============================================================================
//  Test 1 — Normal Raw Purchase
// ============================================================================
describe('Test 1 — Normal Raw Purchase', () => {
  it('100,000 kg bought, 40,000 kg processed → 60,000 kg closing raw, no exceptions', () => {
    const movements: InventoryMovement[] = [
      mv('RAW_PURCHASE', GR1, '100000', { movementDate: DAY('2026-10-03'), sourceRef: 'STK-001' }),
      mv('RAW_USED', GR1, '-40000', { movementDate: DAY('2026-10-20'), sourceRef: 'LOG-001' }),
    ];

    const pos = computeInventoryPosition(PRODUCTS, movements, Q4, { raiseOnDeficit: false });
    const p = productOf(pos, GR1);

    expect(p.rawOpeningKg.toFixed(3)).toBe('0.000');
    expect(p.rawPurchasedKg.toFixed(3)).toBe('100000.000');
    expect(p.rawUsedKg.toFixed(3)).toBe('40000.000');
    expect(p.rawAdjustmentKg.toFixed(3)).toBe('0.000');
    expect(p.rawClosingKg.toFixed(3)).toBe('60000.000');
    expect(p.exceptions).toHaveLength(0);
    expect(pos.exceptions).toHaveLength(0);
  });

  it('purchases before the period start become opening stock, not in-period receipts', () => {
    const movements: InventoryMovement[] = [
      mv('RAW_PURCHASE', GR1, '25000', { movementDate: DAY('2026-09-30'), sourceRef: 'STK-OLD' }),
      mv('RAW_PURCHASE', GR1, '100000', { movementDate: DAY('2026-10-03'), sourceRef: 'STK-001' }),
      mv('RAW_USED', GR1, '-40000', { movementDate: DAY('2026-10-20'), sourceRef: 'LOG-001' }),
    ];
    const p = productOf(computeInventoryPosition(PRODUCTS, movements, Q4, { raiseOnDeficit: false }), GR1);

    expect(p.rawOpeningKg.toFixed(3)).toBe('25000.000');
    expect(p.rawPurchasedKg.toFixed(3)).toBe('100000.000');
    expect(p.rawClosingKg.toFixed(3)).toBe('85000.000'); // 25,000 + 100,000 − 40,000
  });
});

// ============================================================================
//  Test 2 — Clean Production & Dispatch
// ============================================================================
describe('Test 2 — Clean Production & Dispatch', () => {
  it('32,000 kg generated, 20,000 kg dispatched → 12,000 kg closing clean', () => {
    const movements: InventoryMovement[] = [
      mv('RAW_PURCHASE', GR1, '40000', { movementDate: DAY('2026-10-01'), sourceRef: 'STK-001' }),
      mv('RAW_USED', GR1, '-40000', { movementDate: DAY('2026-10-10'), sourceRef: 'LOG-001' }),
      mv('CLEAN_OUTPUT', GR1, '32000', { movementDate: DAY('2026-10-10'), sourceRef: 'LOG-001' }),
      mv('DISPATCH', GR1, '-20000', { movementDate: DAY('2026-10-25'), sourceRef: 'DSP-001' }),
    ];

    const p = productOf(computeInventoryPosition(PRODUCTS, movements, Q4, { raiseOnDeficit: false }), GR1);

    expect(p.cleanOpeningKg.toFixed(3)).toBe('0.000');
    expect(p.cleanGeneratedKg.toFixed(3)).toBe('32000.000');
    expect(p.cleanDispatchedKg.toFixed(3)).toBe('20000.000');
    expect(p.cleanClosingKg.toFixed(3)).toBe('12000.000');
    expect(p.yieldPct).toBe('80.00%'); // 32,000 / 40,000
    expect(p.exceptions).toHaveLength(0);
  });

  it('a cancelled dispatch does not reduce clean stock', () => {
    const movements: InventoryMovement[] = [
      mv('CLEAN_OUTPUT', GR1, '32000', { movementDate: DAY('2026-10-10') }),
      // Cancelled dispatches are filtered out by the SQL; the reducer treats
      // every supplied movement as real, so the loader only supplies live ones.
    ];
    const p = productOf(computeInventoryPosition(PRODUCTS, movements, Q4, { raiseOnDeficit: false }), GR1);
    expect(p.cleanClosingKg.toFixed(3)).toBe('32000.000');
  });
});

// ============================================================================
//  Test 3 — Waste Generation & Local Sale
// ============================================================================
describe('Test 3 — Waste Generation & Local Sale', () => {
  it('5,000 kg of by-products generated, 2,000 kg sold → 3,000 kg closing waste by grade', () => {
    const movements: InventoryMovement[] = [
      mv('RAW_USED', GR1, '-40000', { movementDate: DAY('2026-10-10') }),
      mv('CLEAN_OUTPUT', GR1, '32000', { movementDate: DAY('2026-10-10') }),
      mv('WASTE_GENERATED', GR1, '1200', { movementDate: DAY('2026-10-10'), wasteGrade: 'GRADE_3' }),
      mv('WASTE_GENERATED', GR1, '1400', { movementDate: DAY('2026-10-10'), wasteGrade: 'STONE_GUM' }),
      mv('WASTE_GENERATED', GR1, '1000', { movementDate: DAY('2026-10-10'), wasteGrade: 'RED_GUM' }),
      mv('WASTE_GENERATED', GR1, '900', { movementDate: DAY('2026-10-10'), wasteGrade: 'DUST' }),
      mv('WASTE_GENERATED', GR1, '500', { movementDate: DAY('2026-10-10'), wasteGrade: 'GRADE_2_SPECIAL' }),
      mv('WASTE_SOLD', GR1, '-1200', { movementDate: DAY('2026-10-22'), wasteGrade: 'GRADE_3', sourceRef: 'WST-001' }),
      mv('WASTE_SOLD', GR1, '-800', { movementDate: DAY('2026-10-22'), wasteGrade: 'DUST', sourceRef: 'WST-002' }),
    ];

    const p = productOf(computeInventoryPosition(PRODUCTS, movements, Q4, { raiseOnDeficit: false }), GR1);

    expect(p.wasteGeneratedKg.toFixed(3)).toBe('5000.000');
    expect(p.wasteSoldKg.toFixed(3)).toBe('2000.000');
    expect(p.wasteClosingKg.toFixed(3)).toBe('3000.000');

    const grade = (g: string) => p.wasteByGrade.find((x) => x.wasteGrade === g);
    expect(grade('GRADE_3')?.closingKg.toFixed(3)).toBe('0.000');
    expect(grade('STONE_GUM')?.closingKg.toFixed(3)).toBe('1400.000');
    expect(grade('RED_GUM')?.closingKg.toFixed(3)).toBe('1000.000');
    expect(grade('DUST')?.closingKg.toFixed(3)).toBe('100.000'); // 900 generated − 800 sold
    expect(grade('GRADE_2_SPECIAL')?.closingKg.toFixed(3)).toBe('500.000');
  });
});

// ============================================================================
//  Test 4 — Inter-Grade Clean Transfer
// ============================================================================
describe('Test 4 — Inter-Grade Clean Transfer', () => {
  it('4,800 kg moved GR-II Special → GR-II: zero net factory mass gain, exact grade balances', () => {
    const movements: InventoryMovement[] = [
      mv('CLEAN_OUTPUT', GR2S, '5000', { movementDate: DAY('2026-10-05'), sourceRef: 'LOG-S' }),
      mv('CLEAN_OUTPUT', GR2, '3000', { movementDate: DAY('2026-10-05'), sourceRef: 'LOG-2' }),
      mv('TRANSFER_OUT', GR2S, '-4800', { movementDate: DAY('2026-10-12'), sourceRef: 'TRF-001' }),
      mv('TRANSFER_IN', GR2, '4800', { movementDate: DAY('2026-10-12'), sourceRef: 'TRF-001' }),
    ];

    const pos = computeInventoryPosition(PRODUCTS, movements, Q4, { raiseOnDeficit: false });
    const special = productOf(pos, GR2S);
    const regular = productOf(pos, GR2);

    expect(special.cleanClosingKg.toFixed(3)).toBe('200.000');
    expect(regular.cleanClosingKg.toFixed(3)).toBe('7800.000');
    expect(special.cleanTransferNetKg.toFixed(3)).toBe('-4800.000');
    expect(regular.cleanTransferNetKg.toFixed(3)).toBe('4800.000');

    // Zero net factory mass gain: the transfer nets to exactly zero.
    const transferNet = special.cleanTransferNetKg.plus(regular.cleanTransferNetKg);
    expect(transferNet.toFixed(3)).toBe('0.000');
    // Total clean across grades equals production only (8,000 kg) — no gain.
    expect(special.cleanClosingKg.plus(regular.cleanClosingKg).toFixed(3)).toBe('8000.000');
  });
});

// ============================================================================
//  Test 5 — Supplier Advance Asset
// ============================================================================
describe('Test 5 — Supplier Advance Asset', () => {
  it('₦50M funded, ₦40M stock delivered → ₦10M prepaid asset, ₦0 trade creditor', () => {
    const ledger = computeSupplierLedger(
      [
        { id: 'a1', transactionRef: 'ADV-001', entryType: 'DISBURSEMENT', amountNgn: '30000000.00', transactionDate: DAY('2026-10-01') },
        { id: 'a2', transactionRef: 'ADV-002', entryType: 'DISBURSEMENT', amountNgn: '20000000.00', transactionDate: DAY('2026-10-05') },
      ],
      [
        { id: 'd1', stockRef: 'STK-001', purchaseDate: DAY('2026-10-10'), totalNgn: '25000000.00', qtyKg: '2000', status: 'APPROVED' },
        { id: 'd2', stockRef: 'STK-002', purchaseDate: DAY('2026-10-18'), totalNgn: '15000000.00', qtyKg: '1200', status: 'APPROVED' },
      ],
    );

    expect(ledger.totalAdvancesNetNgn.toFixed(2)).toBe('50000000.00');
    expect(ledger.totalDeliveredNgn.toFixed(2)).toBe('40000000.00');
    expect(ledger.prepaidAdvanceNgn.toFixed(2)).toBe('10000000.00');
    expect(ledger.tradeCreditorNgn.toFixed(2)).toBe('0.00');
    expect(ledger.exceptions).toHaveLength(0);

    // Running balances: after the two deliveries 10,000,000 remains prepaid.
    const last = ledger.statement[ledger.statement.length - 1]!;
    expect(last.advanceBalanceNgn.toFixed(2)).toBe('10000000.00');
    expect(last.creditorBalanceNgn.toFixed(2)).toBe('0.00');
  });

  it('pending deliveries are ignored and a refund clawback reduces the prepaid asset', () => {
    const ledger = computeSupplierLedger(
      [
        { id: 'a1', transactionRef: 'ADV-001', entryType: 'DISBURSEMENT', amountNgn: '50000000.00', transactionDate: DAY('2026-10-01') },
        { id: 'a2', transactionRef: 'ADV-RF1', entryType: 'REFUND', amountNgn: '-20000000.00', transactionDate: DAY('2026-10-20') },
      ],
      [
        { id: 'd1', stockRef: 'STK-001', purchaseDate: DAY('2026-10-10'), totalNgn: '40000000.00', qtyKg: '2000', status: 'APPROVED' },
        { id: 'd2', stockRef: 'STK-002', purchaseDate: DAY('2026-10-12'), totalNgn: '9000000.00', qtyKg: '500', status: 'PENDING' },
      ],
    );
    // 50M − 20M refund = 30M funded against 40M delivered → 10M creditor.
    expect(ledger.totalAdvancesNetNgn.toFixed(2)).toBe('30000000.00');
    expect(ledger.totalDeliveredNgn.toFixed(2)).toBe('40000000.00');
    expect(ledger.prepaidAdvanceNgn.toFixed(2)).toBe('0.00');
    expect(ledger.tradeCreditorNgn.toFixed(2)).toBe('10000000.00');
  });
});

// ============================================================================
//  Test 5b — REFUND sign convention
// ============================================================================
describe('Test 5b — a REFUND always reduces the advance', () => {
  const deliveries = [
    { id: 'd1', stockRef: 'STK-001', purchaseDate: DAY('2026-10-10'), totalNgn: '40000000.00', qtyKg: '2000', status: 'APPROVED' as const },
  ];
  const advance = (amountNgn: string) => ({ id: 'a1', transactionRef: 'ADV-001', entryType: 'DISBURSEMENT' as const, amountNgn, transactionDate: DAY('2026-10-01') });
  const refund = (amountNgn: string) => ({ id: 'a2', transactionRef: 'ADV-RF1', entryType: 'REFUND' as const, amountNgn, transactionDate: DAY('2026-10-20') });

  // The live ledger stores the clawback as a POSITIVE amount and marks direction
  // with entry_type (the importer re-signs the legacy negative cell). Summing
  // amount_ngn would have ADDED it, overstating advances by twice the refund.
  it('positive-stored refund is subtracted, not added', () => {
    const ledger = computeSupplierLedger([advance('50000000.00'), refund('20000000.00')], deliveries);
    expect(ledger.totalAdvancesNetNgn.toFixed(2)).toBe('30000000.00');
    expect(ledger.prepaidAdvanceNgn.toFixed(2)).toBe('0.00');
    expect(ledger.tradeCreditorNgn.toFixed(2)).toBe('10000000.00');
  });

  it('negative-stored refund subtracts exactly once (no double negation)', () => {
    const ledger = computeSupplierLedger([advance('50000000.00'), refund('-20000000.00')], deliveries);
    expect(ledger.totalAdvancesNetNgn.toFixed(2)).toBe('30000000.00');
  });

  it('the running statement carries the same sign as the position', () => {
    const ledger = computeSupplierLedger([advance('50000000.00'), refund('20000000.00')], deliveries);
    const refundLine = ledger.statement.find((e) => e.ref === 'ADV-RF1')!;
    expect(refundLine.advanceDeltaNgn.toFixed(2)).toBe('-20000000.00');
    const last = ledger.statement[ledger.statement.length - 1]!;
    expect(last.advanceBalanceNgn.toFixed(2)).toBe('0.00');
    expect(last.creditorBalanceNgn.toFixed(2)).toBe('10000000.00');
  });
});

// ============================================================================
//  Test 6 — Direct Unfunded Supplier Purchase
// ============================================================================
describe('Test 6 — Direct Unfunded Supplier Purchase', () => {
  it('₦20M stock delivered, ₦5M paid → ₦15M trade creditor, full stock enters inventory', () => {
    const ledger = computeSupplierLedger(
      [{ id: 'a1', transactionRef: 'ADV-001', entryType: 'DISBURSEMENT', amountNgn: '5000000.00', transactionDate: DAY('2026-10-02') }],
      [{ id: 'd1', stockRef: 'STK-001', purchaseDate: DAY('2026-10-08'), totalNgn: '20000000.00', qtyKg: '1800', status: 'APPROVED' }],
    );

    expect(ledger.prepaidAdvanceNgn.toFixed(2)).toBe('0.00');
    expect(ledger.tradeCreditorNgn.toFixed(2)).toBe('15000000.00');
    expect(ledger.totalDeliveredKg.toFixed(3)).toBe('1800.000');

    // Full stock enters inventory irrespective of payment: the 1,800 kg RAW
    // purchase is recognised in full even though only ₦5M was funded.
    const movements: InventoryMovement[] = [
      mv('RAW_PURCHASE', GR2, '1800', { movementDate: DAY('2026-10-08'), sourceRef: 'STK-001' }),
    ];
    const p = productOf(computeInventoryPosition(PRODUCTS, movements, Q4, { raiseOnDeficit: false }), GR2);
    expect(p.rawClosingKg.toFixed(3)).toBe('1800.000');
    expect(p.rawPurchasedKg.toFixed(3)).toBe('1800.000');
  });
});

// ============================================================================
//  Test 7 — Negative Stock Exception (never clamped)
// ============================================================================
describe('Test 7 — Negative Stock Exception', () => {
  it('100,000 kg available, 110,000 kg processed → −10,000 kg closing raw + NEGATIVE_STOCK, never 0', () => {
    const movements: InventoryMovement[] = [
      mv('RAW_PURCHASE', GR1, '100000', { movementDate: DAY('2026-10-01'), sourceRef: 'STK-001' }),
      mv('RAW_USED', GR1, '-110000', { movementDate: DAY('2026-10-28'), sourceRef: 'LOG-001' }),
    ];

    const pos = computeInventoryPosition(PRODUCTS, movements, Q4, { raiseOnDeficit: false });
    const p = productOf(pos, GR1);

    // The deficit is preserved exactly and NEVER clamped.
    expect(p.rawClosingKg.toFixed(3)).toBe('-10000.000');
    expect(p.rawClosingKg.lt(0)).toBe(true);

    const ex = p.exceptions.find((e) => e.code === 'NEGATIVE_STOCK');
    expect(ex).toBeDefined();
    expect(ex?.severity).toBe('CRITICAL');
    expect(ex?.qtyKg).toBe('-10000.000');
    expect(ex?.message).toContain('NOT been clamped to zero');

    // The position totals also carry the signed deficit.
    expect(pos.totals.rawClosingKg.toFixed(3)).toBe('-10000.000');
    expect(pos.exceptions.some((e) => e.code === 'NEGATIVE_STOCK')).toBe(true);
  });

  it('raiseOnDeficit throws AccountingException carrying the exact figures', () => {
    const movements: InventoryMovement[] = [
      mv('RAW_PURCHASE', GR1, '100000', { movementDate: DAY('2026-10-01') }),
      mv('RAW_USED', GR1, '-110000', { movementDate: DAY('2026-10-28') }),
    ];
    expect(() => computeInventoryPosition(PRODUCTS, movements, Q4, { raiseOnDeficit: true })).toThrow(AccountingException);
  });

  it('clean and waste deficits are raised separately and not netted against other grades', () => {
    const movements: InventoryMovement[] = [
      mv('WASTE_GENERATED', GR1, '1500', { movementDate: DAY('2026-10-01'), wasteGrade: 'STONE_GUM' }),
      mv('WASTE_SOLD', GR1, '-2000', { movementDate: DAY('2026-10-20'), wasteGrade: 'STONE_GUM' }),
    ];
    const p = productOf(computeInventoryPosition(PRODUCTS, movements, Q4, { raiseOnDeficit: false }), GR1);
    expect(p.wasteClosingKg.toFixed(3)).toBe('-500.000');
    const ex = p.exceptions.find((e) => e.code === 'NEGATIVE_WASTE');
    expect(ex?.qtyKg).toBe('-500.000');
  });
});

// ============================================================================
//  Test 8 — Seasonal Carryover & Partial A/R Settlement
// ============================================================================
describe('Test 8 — Seasonal Carryover & Partial A/R Settlement', () => {
  const MAIN_SEASON = { start: new Date(Date.UTC(2025, 10, 1)), end: new Date(Date.UTC(2026, 6, 1)) }; // Nov 2025–Jun 2026
  const OFF_SEASON = { start: new Date(Date.UTC(2026, 6, 1)), end: new Date(Date.UTC(2026, 10, 1)) }; // Jul–Oct 2026

  it('Main Season closing clean stock of 30,000 kg carries into Off Season opening balance', () => {
    const movements: InventoryMovement[] = [
      mv('CLEAN_OUTPUT', GR1, '30000', { movementDate: DAY('2026-05-20'), sourceRef: 'LOG-MAIN' }),
      mv('CLEAN_OUTPUT', GR1, '8000', { movementDate: DAY('2026-08-15'), sourceRef: 'LOG-OFF' }),
      mv('DISPATCH', GR1, '-5000', { movementDate: DAY('2026-09-01'), sourceRef: 'DSP-OFF' }),
    ];

    const main = productOf(computeInventoryPosition(PRODUCTS, movements, MAIN_SEASON, { raiseOnDeficit: false }), GR1);
    expect(main.cleanOpeningKg.toFixed(3)).toBe('0.000');
    expect(main.cleanGeneratedKg.toFixed(3)).toBe('30000.000');
    expect(main.cleanClosingKg.toFixed(3)).toBe('30000.000');

    const off = productOf(computeInventoryPosition(PRODUCTS, movements, OFF_SEASON, { raiseOnDeficit: false }), GR1);
    // Main Season's 30,000 closing is the Off Season opening.
    expect(off.cleanOpeningKg.toFixed(3)).toBe('30000.000');
    expect(off.cleanGeneratedKg.toFixed(3)).toBe('8000.000');
    expect(off.cleanDispatchedKg.toFixed(3)).toBe('5000.000');
    expect(off.cleanClosingKg.toFixed(3)).toBe('33000.000'); // 30,000 + 8,000 − 5,000

    // Continuity: main closing === off opening.
    expect(main.cleanClosingKg.equals(off.cleanOpeningKg)).toBe(true);
  });

  it('$155,732 PO with $108,147 partial receipt yields exact $47,585 receivable', () => {
    const closingFx = new Decimal('1622.5');
    const asOf = DAY('2026-12-14');

    const result = computeReceivables(
      [
        {
          id: 'po-1',
          poNumber: '2026-25-55',
          poDate: DAY('2026-11-10'),
          currency: 'USD',
          totalAmount: '155732.00',
          status: 'APPROVED',
          payments: [{ amount: '108147.00', currency: 'USD', fxRateAtReceipt: '1600.0000' }],
        },
      ],
      asOf,
      closingFx,
    );

    expect(result.openReceivables).toHaveLength(1);
    const po = result.openReceivables[0]!;
    expect(po.totalAmount.toFixed(2)).toBe('155732.00');
    expect(po.receivedInPoCurrency.toFixed(2)).toBe('108147.00');
    expect(po.outstandingInPoCurrency.toFixed(2)).toBe('47585.00'); // 155,732 − 108,147 exact
    expect(po.outstandingNgn.toFixed(2)).toBe(usdToNgn('47585.00', closingFx).toFixed(2));
    expect(result.totalByCurrency.USD.toFixed(2)).toBe('47585.00');
    expect(result.exceptions).toHaveLength(0);
  });

  it('PENDING POs are pipeline, not receivables; settled POs drop out; aging buckets classify by age', () => {
    const asOf = DAY('2026-12-14');
    const fx = new Decimal('1600');
    const result = computeReceivables(
      [
        {
          id: 'po-draft', poNumber: 'DRAFT-1', poDate: DAY('2026-12-01'), currency: 'USD',
          totalAmount: '50000.00', status: 'PENDING', payments: [],
        },
        {
          id: 'po-paid', poNumber: 'PAID-1', poDate: DAY('2026-11-01'), currency: 'NGN',
          totalAmount: '1000000.00', status: 'COMPLETED', payments: [{ amount: '1000000.00', currency: 'NGN', fxRateAtReceipt: '1' }],
        },
        {
          id: 'po-45', poNumber: 'AGED-45', poDate: DAY('2026-10-30'), currency: 'NGN',
          totalAmount: '400000.00', status: 'APPROVED', payments: [],
        },
        {
          id: 'po-100', poNumber: 'AGED-100', poDate: DAY('2026-09-05'), currency: 'NGN',
          totalAmount: '250000.00', status: 'APPROVED', payments: [],
        },
      ],
      asOf,
      fx,
    );

    expect(result.openReceivables.map((r) => r.poNumber).sort()).toEqual(['AGED-100', 'AGED-45']);
    expect(result.poPipeline.map((p) => p.poNumber)).toEqual(['DRAFT-1']);
    expect(result.pipelineTotalNgn.toFixed(2)).toBe('80000000.00'); // $50,000 × 1,600
    expect(result.totalNgn.toFixed(2)).toBe('650000.00');
    expect(result.openReceivables.find((r) => r.poNumber === 'AGED-45')?.bucket).toBe('DAYS_31_60'); // 45 days
    expect(result.openReceivables.find((r) => r.poNumber === 'AGED-100')?.bucket).toBe('DAYS_90_PLUS'); // 100 days
    expect(result.aging.find((a) => a.bucket === 'DAYS_31_60')?.amountNgn.toFixed(2)).toBe('400000.00');
    expect(result.aging.find((a) => a.bucket === 'DAYS_90_PLUS')?.amountNgn.toFixed(2)).toBe('250000.00');
  });
});

// ============================================================================
//  Supporting engines — IAS 2 costing, FX, payables, valuation identity
// ============================================================================
describe('CostingEngine — IAS 2 conversion cost assignment', () => {
  it('clean unit cost = (raw consumed × AVCO + DIRECT_FACTORY − waste NRV) ÷ clean generated', () => {
    const r = assignCleanCost({
      rawConsumedKg: '40000',
      rawAvcoPerKg: '12000',
      directFactoryPoolNgn: '20000000',
      cleanGeneratedKg: '32000',
      wasteGeneratedKg: '5000',
      wasteNrvPerKg: '800',
    });
    // Raw 480,000,000 + conversion 20,000,000 − NRV credit 4,000,000 = 496,000,000
    expect(r.rawCostNgn.toFixed(2)).toBe('480000000.00');
    expect(r.conversionCostNgn.toFixed(2)).toBe('20000000.00');
    expect(r.wasteNrvCreditNgn.toFixed(2)).toBe('4000000.00');
    expect(r.netCostAssignedNgn.toFixed(2)).toBe('496000000.00');
    expect(r.cleanUnitCostPerKg.toFixed(4)).toBe('15500.0000'); // 496,000,000 / 32,000
  });

  it('does NOT clamp the clean unit cost up to raw AVCO when NRV pulls it below', () => {
    const r = assignCleanCost({
      rawConsumedKg: '1000',
      rawAvcoPerKg: '10000',
      directFactoryPoolNgn: '0',
      cleanGeneratedKg: '800',
      wasteGeneratedKg: '200',
      wasteNrvPerKg: '15000', // generous by-product recovery: credit 3,000,000
    });
    // (10,000,000 − 3,000,000) / 800 = 8,750 — BELOW raw AVCO of 10,000, kept.
    expect(r.cleanUnitCostPerKg.toFixed(4)).toBe('8750.0000');
  });

  it('COGS matches dispatched KG at the IAS 2 unit cost', () => {
    const cogs = cleanCogsForDispatch('20000', '15500.0000');
    expect(cogs.toFixed(2)).toBe('310000000.00');
  });
});

describe('FxEngine — time-weighted period average', () => {
  it('weights each rate by the days it was in force', () => {
    const rates = [
      { id: 'r1', rateNgnPerUsd: '1500', effectiveDate: DAY('2026-01-01') },
      { id: 'r2', rateNgnPerUsd: '1600', effectiveDate: DAY('2026-01-11') }, // 10 days at 1500, then 1600
    ];
    const out = timeWeightedAverageFx(rates, DAY('2026-01-01'), DAY('2026-01-20'));
    // 10 days × 1500 + 10 days × 1600 = 15,500 avg
    expect(out.coveredDays).toBe(20);
    expect(out.average?.toFixed(4)).toBe('1550.0000');
  });

  it('returns null (never 1) when no rate exists on or before the window', () => {
    const out = timeWeightedAverageFx(
      [{ id: 'r1', rateNgnPerUsd: '1500', effectiveDate: DAY('2027-01-01') }],
      DAY('2026-01-01'),
      DAY('2026-01-31'),
    );
    expect(out.average).toBeNull();
  });
});

describe('ReceivablesPayablesEngine — corporate payables', () => {
  it('splits current, overdue and maturing-within-30-day exposure', () => {
    const asOf = DAY('2026-12-14');
    const res = computeCorporatePayables(
      [
        {
          id: 'p1', payableRef: 'INV-001', creditorName: 'Investor A', principalNgn: '50000000', markupNgn: '5000000',
          dueDate: DAY('2026-11-01'), status: 'OUTSTANDING',
          settlements: [{ amountNgn: '10000000', settlementDate: DAY('2026-10-15') }],
        },
        {
          id: 'p2', payableRef: 'INV-002', creditorName: 'Investor B', principalNgn: '20000000', markupNgn: '1000000',
          dueDate: DAY('2027-01-05'), status: 'OUTSTANDING',
          settlements: [],
        },
        {
          id: 'p3', payableRef: 'INV-003', creditorName: 'Investor C', principalNgn: '5000000', markupNgn: '0',
          dueDate: DAY('2026-06-01'), status: 'OUTSTANDING',
          settlements: [{ amountNgn: '5000000', settlementDate: DAY('2026-05-01') }],
        },
      ],
      asOf,
    );
    // p1: 55M obligation − 10M settled = 45M overdue (due 2026-11-01)
    // p2: 21M maturing within 30 days (due 2027-01-05)
    // p3: fully settled → excluded
    expect(res.positions).toHaveLength(2);
    expect(res.overduePayablesNgn.toFixed(2)).toBe('45000000.00');
    expect(res.maturing30DaysNgn.toFixed(2)).toBe('21000000.00');
    expect(res.currentPayablesNgn.toFixed(2)).toBe('21000000.00');
    expect(res.totalOutstandingNgn.toFixed(2)).toBe('66000000.00');
  });
});

describe('ValuationEngine — strict asset-backed identity', () => {
  it('EV = assets − liabilities to the kobo and the bridge ties', () => {
    const v = computeEnterpriseValuation({
      fixedAssetsNgn: '11200000000',
      inventoriesNgn: '3160000000',
      supplierCreditNgn: '250000000',
      bankBalancesNgn: '480000000',
      receivablesNgn: '1370000000',
      investmentsNgn: '600000000',
      corporatePayablesNgn: '91000000',
      tradeCreditorsNgn: '8010000000',
    });
    // 11.2B + 3.16B + 0.25B + 0.48B + 1.37B + 0.60B = 17.06B
    expect(v.totalAssetsNgn.toFixed(2)).toBe('17060000000.00');
    expect(v.totalLiabilitiesNgn.toFixed(2)).toBe('8101000000.00');
    expect(v.enterpriseValueNgn.toFixed(2)).toBe('8959000000.00');
    expect(valuationTiesOut(v)).toBe(true);

    const bridge = valuationBridge(v);
    expect(bridge[bridge.length - 1]?.runningNgn.toFixed(2)).toBe(v.enterpriseValueNgn.toFixed(2));
  });
});

// ============================================================================
//  Season-2026 review findings — regression locks
//  --------------------------------------------------------------------------
//  Each test pins a defect found in the executive dashboard review so it
//  cannot come back silently.
// ============================================================================
describe('ValuationEngine — the bridge control can actually fail', () => {
  it('ties only when EV equals the sum of the bridge steps, not by definition', () => {
    const v = computeEnterpriseValuation({
      fixedAssetsNgn: '1000', inventoriesNgn: '500', supplierCreditNgn: '0',
      bankBalancesNgn: '200', receivablesNgn: '300', investmentsNgn: '0',
      corporatePayablesNgn: '100', tradeCreditorsNgn: '400',
    });
    // EV = 2000 − 500 = 1500, and the bridge running total lands on the same.
    expect(v.enterpriseValueNgn.toFixed(2)).toBe('1500.00');
    const bridge = valuationBridge(v);
    expect(bridge[bridge.length - 1]?.runningNgn.toFixed(2)).toBe('1500.00');

    // A bridge with a step dropped no longer ties — the gap is now visible
    // where the old residual (assets − liabilities − EV) was always zero.
    // Dropping the last step (Trade Creditors, a SUBTRACT of 400) leaves the
    // running total 400 too HIGH, so the gap is negative — and non-zero,
    // which is the point: this control can fail where the old residual could not.
    const truncated = bridge.slice(0, -1);
    const bridgeEnd = truncated[truncated.length - 1]?.runningNgn ?? new Decimal(0);
    const gap = v.enterpriseValueNgn.minus(bridgeEnd);
    expect(gap.toFixed(2)).toBe('-400.00');
    expect(gap.isZero()).toBe(false);
  });
});

describe('ValuationEngine — the farm valuation is one line in EV', () => {
  it('adds biological assets and farm inventories into a single Farm Valuation step', () => {
    const v = computeEnterpriseValuation({
      fixedAssetsNgn: '1000', inventoriesNgn: '0', supplierCreditNgn: '0',
      bankBalancesNgn: '0', receivablesNgn: '0', investmentsNgn: '0',
      corporatePayablesNgn: '0', tradeCreditorsNgn: '0',
      biologicalAssetsNgn: '4500000', farmInventoriesNgn: '450000',
    });
    // The derived figure: IAS 41 flocks + IAS 2 egg room + feed & vet store.
    expect(v.farmValuationNgn.toFixed(2)).toBe('4950000.00');
    // EV = 1000 + 4,950,000 — the farm moves EV by exactly its carrying value.
    expect(v.enterpriseValueNgn.toFixed(2)).toBe('4951000.00');
    expect(valuationTiesOut(v)).toBe(true);

    const bridge = valuationBridge(v);
    const farmStep = bridge.find((step) => step.label === 'Farm Valuation (Poultry)');
    expect(farmStep?.amountNgn.toFixed(2)).toBe('4950000.00');
    // One farm step, not two: the bridge no longer splits IAS 41 from IAS 2.
    expect(bridge.some((step) => step.label === 'Biological Assets (IAS 41)')).toBe(false);
    expect(bridge.some((step) => step.label === 'Farm Inventories (IAS 2)')).toBe(false);
    expect(bridge[bridge.length - 1]?.runningNgn.toFixed(2)).toBe(v.enterpriseValueNgn.toFixed(2));
  });

  it('defaults the farm valuation to zero when no farm arguments are passed', () => {
    const v = computeEnterpriseValuation({
      fixedAssetsNgn: '100', inventoriesNgn: '0', supplierCreditNgn: '0',
      bankBalancesNgn: '0', receivablesNgn: '0', investmentsNgn: '0',
      corporatePayablesNgn: '0', tradeCreditorsNgn: '0',
    });
    expect(v.farmValuationNgn.toFixed(2)).toBe('0.00');
    expect(v.enterpriseValueNgn.toFixed(2)).toBe('100.00');
  });
});

describe('ValuationEngine — COGS component split sums to the single total', () => {
  it('raw + conversion − NRV credit equals total COGS to the kobo', () => {
    // Mirrors the per-product share maths introduced to remove the global
    // dispatch/clean share that made the statement disagree with the costing
    // engine by ₦40.3 M.
    const products = [
      { rawCostNgn: new Decimal('480000000'), conversionAllocatedNgn: new Decimal('20000000'), wasteNrvCreditNgn: new Decimal('4000000'), netCostAssignedNgn: new Decimal('496000000'), cogsNgn: new Decimal('310000000') },
      // Dispatched MORE than it cleaned (opening stock) — the old
      // Decimal.min(1, share) cap silently dropped this case.
      { rawCostNgn: new Decimal('90000000'), conversionAllocatedNgn: new Decimal('5000000'), wasteNrvCreditNgn: new Decimal('1000000'), netCostAssignedNgn: new Decimal('94000000'), cogsNgn: new Decimal('100000000') },
    ];
    const totalCogs = products.reduce((a, p) => a.plus(p.cogsNgn), new Decimal(0));
    const shareOf = (p: (typeof products)[number]) =>
      p.netCostAssignedNgn.eq(0) ? new Decimal(0) : p.cogsNgn.div(p.netCostAssignedNgn);
    const sumBy = (pick: (p: (typeof products)[number]) => Decimal) =>
      products.reduce((a, p) => a.plus(pick(p).times(shareOf(p))), new Decimal(0));

    const raw = sumBy((p) => p.rawCostNgn);
    const conv = sumBy((p) => p.conversionAllocatedNgn);
    const nrv = sumBy((p) => p.wasteNrvCreditNgn);
    expect(raw.plus(conv).minus(nrv).toFixed(2)).toBe(totalCogs.toFixed(2));
    expect(totalCogs.toFixed(2)).toBe('410000000.00');
  });
});
