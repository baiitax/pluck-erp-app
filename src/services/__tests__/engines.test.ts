import { describe, expect, it } from 'vitest';
import { Decimal } from '@/lib/money';

import { AccountingException } from '../errors';
import {
  cleanAvcoPool,
  contractMargin,
  costRun,
  dispatchCogs,
  rawAvco,
  type WasteByProductsKg,
} from '../costing-engine';
import { computeMovements, type StockMovement } from '../inventory-engine';
import { computeSupplierLedger } from '../supplier-ledger-engine';
import { realisedFxGainLoss, resolveFx, requireClosingFx, unrealisedFxRevaluation } from '../fx-engine';
import { computeEnterpriseValuation, valuationBridge, valuationTiesOut } from '../valuation-engine';

const byProducts: WasteByProductsKg = {
  redGumKg: '180',
  dangerKg: '45',
  stoneGumKg: '120',
  tsakiKg: '90',
  dustKg: '210',
  grade3Kg: '420',
  powderKg: '150',
  grade2SpecialKg: '300',
  unseenLossKg: '245',
};
const nrv = {
  redGumKg: '1200', dangerKg: '500', stoneGumKg: '800', tsakiKg: '700', dustKg: '200',
  grade3Kg: '300', powderKg: '600', grade2SpecialKg: '900', unseenLossKg: '0',
};

describe('InventoryEngine.computeMovements', () => {
  const mv = (type: string, qty: string, extra: Partial<StockMovement> = {}): StockMovement => ({
    movementType: type, sourceId: 's', sourceRef: 'r', movementDate: new Date('2026-12-01'),
    productId: 'p1', productLegacyCode: 'Plck-Prd-0001', productName: 'GR-I', productGrade: 'GR_I',
    qtyKg: qty, ...extra,
  });

  it('Opening + Inflow - Outflow = Closing', () => {
    const opening = new Map([['p1', { qtyKg: '1000', label: { productName: 'GR-I', productLegacyCode: 'Plck-Prd-0001', productGrade: 'GR_I' } }]]);
    const summary = computeMovements('RAW', opening, [mv('STOCK_PURCHASE', '8000'), mv('CONSUME', '-6240')]);
    expect(summary.openingKg.toFixed(3)).toBe('1000.000');
    expect(summary.inflowKg.toFixed(3)).toBe('8000.000');
    expect(summary.outflowKg.toFixed(3)).toBe('6240.000');
    expect(summary.closingKg.toFixed(3)).toBe('2760.000');
    expect(summary.exceptions).toHaveLength(0);
  });

  it('raises AccountingException on a negative closing balance and does NOT clamp', () => {
    const opening = new Map([['p1', { qtyKg: '100' }]]);
    expect(() => computeMovements('CLEAN', opening, [mv('DISPATCH', '-250')])).toThrow(AccountingException);
    const summary = computeMovements('CLEAN', opening, [mv('DISPATCH', '-250')], { raiseOnDeficit: false });
    expect(summary.closingKg.toFixed(3)).toBe('-150.000'); // not zero
    expect(summary.exceptions[0]?.code).toBe('NEGATIVE_STOCK');
  });

  it('separates WASTE buckets by grade', () => {
    const opening = new Map<string, { qtyKg: string }>();
    const summary = computeMovements('WASTE', opening, [
      mv('WASTE_GENERATED', '500', { wasteGrade: 'DUST' }),
      mv('WASTE_SOLD', '-100', { wasteGrade: 'DUST' }),
      mv('WASTE_GENERATED', '300', { wasteGrade: 'RED_GUM' }),
    ]);
    const dust = summary.byProduct.find((b) => b.wasteGrade === 'DUST');
    const red = summary.byProduct.find((b) => b.wasteGrade === 'RED_GUM');
    expect(dust?.closingKg.toFixed(3)).toBe('400.000');
    expect(red?.closingKg.toFixed(3)).toBe('300.000');
    expect(summary.closingKg.toFixed(3)).toBe('700.000');
  });
});

describe('CostingEngine — IAS 2 AVCO', () => {
  it('raw AVCO is value-weighted, not a simple average', () => {
    const r = rawAvco({
      openingQtyKg: '1000', openingValueNgn: '10000000',
      purchases: [
        { qtyKg: '8000', totalNgn: '100000000' },
        { qtyKg: '4000', totalNgn: '56000000' },
      ],
    });
    // 166,000,000 / 13,000 = 12,769.2308
    expect(r.avcoPerKg.toFixed(4)).toBe('12769.2308');
  });

  it('allocates DIRECT_FACTORY conversion by clean-output share and deducts NRV', () => {
    const run = costRun({
      rawUsedKg: '8000', cleanOutputKg: '6240',
      rawAvcoPerKg: '12500',
      periodConversionPoolNgn: '28000000',
      periodTotalCleanOutputKg: '62400',
      byProducts, nrvPerKg: nrv,
    });
    expect(run.rawCostNgn.toFixed(2)).toBe('100000000.00');
    expect(run.conversionAllocatedNgn.toFixed(2)).toBe('2800000.00'); // 10% share
    // NRV credit: 180*1200 + 45*500 + 120*800 + 90*700 + 210*200 + 420*300 + 150*600 + 300*900 + 0
    //        = 216000 + 22500 + 96000 + 63000 + 42000 + 126000 + 90000 + 270000 = 925,500
    expect(run.byProductNrvCreditNgn.toFixed(2)).toBe('925500.00');
    expect(run.netCleanCostNgn.toFixed(2)).toBe('101874500.00');
    expect(run.cleanUnitCostPerKg.toFixed(4)).toBe('16326.0417');
    // 101,874,500 / 6,240 = 16,326.041666... -> 16326.0417 (4dp)
    expect(run.yieldPct).toBe('78.00%');
    expect(run.unexplainedGapKg.toFixed(3)).toBe('0.000'); // raw - clean - byproducts = 0
  });

  it('throws when NRV credit exceeds raw + conversion', () => {
    expect(() =>
      costRun({
        rawUsedKg: '100', cleanOutputKg: '50', rawAvcoPerKg: '10',
        periodConversionPoolNgn: '0', periodTotalCleanOutputKg: '50',
        byProducts: { ...byProducts, redGumKg: '1000', dangerKg: '0', stoneGumKg: '0', tsakiKg: '0', dustKg: '0', grade3Kg: '0', powderKg: '0', grade2SpecialKg: '0', unseenLossKg: '0' },
        nrvPerKg: { redGumKg: '5000' },
      }),
    ).toThrow(AccountingException);
  });

  it('clean AVCO pool and dispatch COGS', () => {
    const pool = cleanAvcoPool({
      openingQtyKg: '0', openingValueNgn: '0',
      runs: [
        { cleanOutputKg: '6240', netCleanCostNgn: '101874500' },
        { cleanOutputKg: '6240', netCleanCostNgn: '101874500' },
      ],
    });
    // 203,749,000 / 12,480 = 16,326.041666... -> 16326.0417
    expect(pool.avcoPerKg.toFixed(4)).toBe('16326.0417');
    expect(dispatchCogs('1000', pool.avcoPerKg.toFixed(4)).toFixed(2)).toBe('16326041.70');
  });

  it('contract margin converts USD revenue at FX and nets landed cost', () => {
    const m = contractMargin({ qtyKg: '40000', unitPrice: '4.25', currency: 'USD', fxNgnPerUsd: '1600', landedUnitCostNgn: '4500' });
    expect(m.revenueNgn.toFixed(2)).toBe('272000000.00'); // 40000*4.25*1600
    expect(m.cogsNgn.toFixed(2)).toBe('180000000.00');
    expect(m.grossProfitNgn.toFixed(2)).toBe('92000000.00');
    expect(m.marginPct).toBe('33.8%');
    expect(m.fobUsdPerMt.toFixed(4)).toBe('2812.5000');
  });
});

describe('SupplierLedgerEngine', () => {
  const adv = (t: 'DISBURSEMENT' | 'REFUND' | 'ADJUSTMENT', amt: string, d: string) => ({
    id: t + amt, transactionRef: 'ADV-' + amt, entryType: t, amountNgn: amt,
    transactionDate: new Date(d), description: null,
  });
  const del = (ref: string, amt: string, d: string, status: 'APPROVED' | 'PENDING' | 'CANCELLED' = 'APPROVED') => ({
    id: ref, stockRef: ref, purchaseDate: new Date(d), totalNgn: amt, qtyKg: '1000', status,
  });

  it('advance exceeds delivery -> prepaid asset, no creditor', () => {
    const r = computeSupplierLedger([adv('DISBURSEMENT', '5000000', '2026-12-01')], [del('STK1', '3000000', '2026-12-03')]);
    expect(r.prepaidAdvanceNgn.toFixed(2)).toBe('2000000.00');
    expect(r.tradeCreditorNgn.toFixed(2)).toBe('0.00');
  });

  it('delivery exceeds advance -> trade creditor, no asset', () => {
    const r = computeSupplierLedger([adv('DISBURSEMENT', '2000000', '2026-12-01')], [del('STK1', '5000000', '2026-12-03')]);
    expect(r.prepaidAdvanceNgn.toFixed(2)).toBe('0.00');
    expect(r.tradeCreditorNgn.toFixed(2)).toBe('3000000.00');
  });

  it('refund/clawback reduces the advance and statement runs chronologically', () => {
    const r = computeSupplierLedger(
      [adv('DISBURSEMENT', '5000000', '2026-12-01'), adv('REFUND', '-1500000', '2026-12-02')],
      [del('STK1', '2000000', '2026-12-03')],
    );
    expect(r.totalAdvancesNetNgn.toFixed(2)).toBe('3500000.00');
    expect(r.prepaidAdvanceNgn.toFixed(2)).toBe('1500000.00');
    expect(r.statement.map((s) => s.kind)).toEqual(['ADVANCE', 'ADVANCE', 'DELIVERY']);
    expect(r.statement.at(-1)?.advanceBalanceNgn.toFixed(2)).toBe('1500000.00');
  });

  it('ignores PENDING and CANCELLED deliveries', () => {
    const r = computeSupplierLedger([adv('DISBURSEMENT', '1000000', '2026-12-01')], [
      del('STK1', '5000000', '2026-12-03', 'PENDING'),
      del('STK2', '9000000', '2026-12-04', 'CANCELLED'),
    ]);
    expect(r.totalDeliveredNgn.toFixed(2)).toBe('0.00');
    expect(r.prepaidAdvanceNgn.toFixed(2)).toBe('1000000.00');
  });
});

describe('FXEngine', () => {
  const rates = [
    { id: '1', rateNgnPerUsd: '1500', effectiveDate: new Date('2026-11-01') },
    { id: '2', rateNgnPerUsd: '1550', effectiveDate: new Date('2026-11-20') },
    { id: '3', rateNgnPerUsd: '1600', effectiveDate: new Date('2026-12-05') },
    { id: '4', rateNgnPerUsd: '1615', effectiveDate: new Date('2026-12-10') },
  ];

  it('resolves spot, closing and period average', () => {
    const b = resolveFx(rates, {
      reportingDate: new Date('2026-12-10'), periodStart: new Date('2026-12-01'),
      periodEnd: new Date('2026-12-31'), today: new Date('2026-12-14'),
    });
    expect(b.closing?.toFixed(4)).toBe('1615.0000');
    expect(b.average?.toFixed(4)).toBe('1607.5000'); // (1600+1615)/2
    expect(b.spot?.toFixed(4)).toBe('1615.0000');
  });

  it('raises when no closing rate exists', () => {
    const b = resolveFx(rates, {
      reportingDate: new Date('2026-10-01'), periodStart: new Date('2026-10-01'),
      periodEnd: new Date('2026-10-31'), today: new Date('2026-10-15'),
    });
    expect(() => requireClosingFx(b)).toThrow(AccountingException);
  });

  it('realised FX gain and loss on settlement', () => {
    const gain = realisedFxGainLoss('100000', '1500', '1600');
    expect(gain.gainLossNgn.toFixed(2)).toBe('10000000.00');
    const loss = realisedFxGainLoss('100000', '1700', '1600');
    expect(loss.gainLossNgn.toFixed(2)).toBe('-10000000.00');
  });

  it('unrealised revaluation', () => {
    const r = unrealisedFxRevaluation('50000', '1550', '1615');
    expect(r.gainLossNgn.toFixed(2)).toBe('3250000.00');
  });
});

describe('ValuationEngine — asset-backed EV', () => {
  it('EV equals the identity and the bridge ties out', () => {
    const v = computeEnterpriseValuation({
      fixedAssetsNgn: '450000000',
      inventoriesNgn: '318500000',
      supplierCreditNgn: '14500000',
      bankBalancesNgn: '286000000',
      receivablesNgn: '402000000',
      investmentsNgn: '88000000',
      corporatePayablesNgn: '96500000',
      tradeCreditorsNgn: '32400000',
    });
    expect(v.totalAssetsNgn.toFixed(2)).toBe('1559000000.00');
    expect(v.totalLiabilitiesNgn.toFixed(2)).toBe('128900000.00');
    expect(v.enterpriseValueNgn.toFixed(2)).toBe('1430100000.00');
    expect(valuationTiesOut(v)).toBe(true);
    const bridge = valuationBridge(v);
    expect(bridge.at(-1)?.runningNgn.equals(v.enterpriseValueNgn)).toBe(true);
    // 9 steps: the two poultry lines (IAS 41 biological assets + IAS 2 farm
    // inventories) are now one "Farm Valuation (Poultry)" step, so a Director
    // reads what the farm adds to EV without adding two lines mentally.
    expect(bridge).toHaveLength(9);
    expect(bridge.map((s) => s.label)).toContain('Farm Valuation (Poultry)');
  });
});
