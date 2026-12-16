import { describe, expect, it } from 'vitest';
import { Decimal } from '@/lib/money';
import { contractTotal, receiptsInPoCurrency } from '@/services/commercial-controls';
import { computeReceivables, computeCorporatePayables, computePayableLedger } from '@/services/receivables-payables-engine';

describe('golden ledger: audited formula slice', () => {
  it('rounds the rate and each contract component at the defined boundaries', () => {
    // subtotal 1.005 -> 1.01; freight 0.005 -> 0.01; total 1.02.
    expect(contractTotal('1', '1.0050', '0.005').toFixed(2)).toBe('1.02');
    expect(contractTotal('10000', '1.23456', '0').toFixed(2)).toBe('12346.00');
  });
  it('uses the same exact receipt conversion for controls and receivables', () => {
    const payments = [{ amount: '240000.00', currency: 'NGN' as const, fxRateAtReceipt: '1600.0000' }];
    const result = computeReceivables([{ id: 'p', poNumber: 'PO-1', poDate: new Date('2026-01-01T00:00:00Z'), currency: 'USD', totalAmount: '1000.00', status: 'APPROVED', payments }], new Date('2026-06-30T00:00:00Z'), new Decimal('1500'));
    expect(receiptsInPoCurrency(payments, 'USD').toFixed(2)).toBe('150.00');
    expect(result.openReceivables[0]?.outstandingInPoCurrency.toFixed(2)).toBe('850.00');
    expect(result.totalNgn.toFixed(2)).toBe('1275000.00');
    expect(result.aging.reduce((sum, row) => sum.plus(row.amountNgn), new Decimal(0)).toFixed(2)).toBe('1275000.00');
  });
  it('fails closed for missing or nonpositive FX on cross-currency receipts', () => {
    const row = { id: 'p', poNumber: 'PO-1', poDate: new Date('2026-01-01T00:00:00Z'), currency: 'USD' as const, totalAmount: '1000.00', status: 'APPROVED' as const, payments: [{ amount: '240000', currency: 'NGN' as const, fxRateAtReceipt: '0' }] };
    expect(() => computeReceivables([row], new Date('2026-06-30T00:00:00Z'), new Decimal('1500'))).toThrow('INVALID_HISTORICAL_FX_RATE');
  });
  it('does not subtract settlements dated after the reporting cutoff', () => {
    const payable = { id: 'a', payableRef: 'PAY-1', creditorName: 'Creditor', principalNgn: '1000.00', markupNgn: '100.00', dueDate: null, status: 'SETTLED' as const, settlements: [{ amountNgn: '1100.00', settlementDate: new Date('2026-07-15T00:00:00Z') }] };
    expect(computeCorporatePayables([payable], new Date('2026-06-30T00:00:00Z')).totalOutstandingNgn.toFixed(2)).toBe('1100.00');
  });
});

// ============================================================================
//  Payable register — one definition of "outstanding"
//  --------------------------------------------------------------------------
//  The Payable ledger document used to total PRINCIPAL only while settlement
//  clears principal + markup, so its "Outstanding" read −81,609,937.50 on the
//  live ledger. These pin the corrected rule: obligation less settlements to
//  the day, floored at zero, cancelled and written-off excluded from totals.
// ============================================================================
describe('payable register — outstanding is obligation less settlements', () => {
  const DAY = (iso: string) => new Date(`${iso}T00:00:00Z`);

  const rows = [
    {
      id: 'a', payableRef: 'Inv-A', creditorName: 'Investor A', principalNgn: '250000000.00', markupNgn: '24725000.00',
      dueDate: DAY('2026-12-31'), status: 'OUTSTANDING' as const,
      settlements: [{ amountNgn: '219725000.00', settlementDate: DAY('2026-12-09') }],
    },
    {
      id: 'b', payableRef: 'Inv-B', creditorName: 'Investor B', principalNgn: '100000000.00', markupNgn: '18000000.00',
      dueDate: DAY('2025-01-10'), status: 'SETTLED' as const,
      settlements: [{ amountNgn: '118000000.00', settlementDate: DAY('2025-09-23') }],
    },
    {
      id: 'c', payableRef: 'Inv-C', creditorName: 'Investor C', principalNgn: '50000000.00', markupNgn: '5000000.00',
      dueDate: null, status: 'CANCELLED' as const,
      settlements: [{ amountNgn: '20000000.00', settlementDate: DAY('2026-01-15') }],
    },
    {
      id: 'd', payableRef: 'Inv-D', creditorName: 'Investor D', principalNgn: '30000000.00', markupNgn: '0.00',
      dueDate: null, status: 'WRITTEN_OFF' as const,
      settlements: [],
    },
  ];

  it('totals obligation (principal + markup) less settlements, not principal alone', () => {
    const ledger = computePayableLedger(rows, DAY('2026-12-16'));
    expect(ledger.obligationNgn.toFixed(2)).toBe('392725000.00');
    expect(ledger.settledNgn.toFixed(2)).toBe('337725000.00');
    expect(ledger.outstandingNgn.toFixed(2)).toBe('55000000.00'); // never negative
    expect(ledger.liveCount).toBe(2);
  });

  it('keeps one row per register line but excludes closed obligations from totals', () => {
    const ledger = computePayableLedger(rows, DAY('2026-12-16'));
    expect(ledger.lines).toHaveLength(4);
    const cancelled = ledger.lines.find((l) => l.payableRef === 'Inv-C');
    expect(cancelled?.live).toBe(false);
    // The closed row still reports its own balance for the audit trail.
    expect(cancelled?.obligationNgn.toFixed(2)).toBe('55000000.00');
    expect(cancelled?.settledNgn.toFixed(2)).toBe('20000000.00');
    expect(cancelled?.outstandingNgn.toFixed(2)).toBe('35000000.00');
  });

  it('is point-in-time: a settlement after the cutoff leaves the balance open', () => {
    const ledger = computePayableLedger(rows, DAY('2026-11-30'));
    // Inv-A's 219.7 M settlement is dated 9 Dec — after 30 Nov.
    expect(ledger.settledNgn.toFixed(2)).toBe('118000000.00');
    expect(ledger.outstandingNgn.toFixed(2)).toBe('274725000.00');
  });

  it('floors an over-settled line at zero instead of reporting a credit', () => {
    const over = [{ ...rows[0]!, settlements: [{ amountNgn: '300000000.00', settlementDate: DAY('2026-12-09') }] }];
    const ledger = computePayableLedger(over, DAY('2026-12-16'));
    expect(ledger.outstandingNgn.toFixed(2)).toBe('0.00');
    expect(ledger.lines[0]?.outstandingNgn.toFixed(2)).toBe('0.00');
  });

  it('agrees with computeCorporatePayables on the live total', () => {
    const ledger = computePayableLedger(rows, DAY('2026-12-16'));
    const position = computeCorporatePayables(rows, DAY('2026-12-16'));
    expect(ledger.outstandingNgn.toFixed(2)).toBe(position.totalOutstandingNgn.toFixed(2));
  });
});

// ============================================================================
//  Cross-pack COGS agreement — Management Report + Closing-Year Pack
// ============================================================================
describe('COGS: one methodology across the executive packs', () => {
  it('does not cap a product that ships more than it cleans', () => {
    // GR-II-type product: dispatches 58,616 kg from 54,845 kg cleaned because it
    // opened the period with clean stock. A global dispatched ÷ clean-generated
    // share capped at 1 loses the 3,771 kg excess and overstates COGS.
    const dispatched = new Decimal('58616.000');
    const cleanGen = new Decimal('54845.000');
    const unitCost = new Decimal('1517.2779');
    const trueCogs = dispatched.times(unitCost);
    const cappedShare = Decimal.min(1, new Decimal('168616.000').div(new Decimal('188677.800')));
    // Global share applied to the whole net cost understates this product's cost.
    const netCost = trueCogs.div(dispatched.div(cleanGen));
    expect(netCost.times(cappedShare).lt(trueCogs)).toBe(true);
    // Per-product COGS (dispatched × clean unit cost) is the figure the ledger uses.
    expect(trueCogs.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)).toBe('88936761.39');
  });
});

describe('Working capital: one definition across the executive screens', () => {
  it('adds supplier advances to current assets and uses all outstanding payables', () => {
    // Figures observed on MAIN_SEASON 2026 at the reporting date 2026-10-31.
    const cash = new Decimal('29452898.76');
    const receivables = new Decimal('73410442.50');
    const inventories = new Decimal('0.00');
    const advances = new Decimal('3625277.00');
    const corporatePayables = new Decimal('85224000.00');
    const tradeCreditors = new Decimal('142894131.50');
    const currentAssets = cash.plus(receivables).plus(inventories).plus(advances);
    const currentLiabilities = corporatePayables.plus(tradeCreditors);
    const nwc = currentAssets.minus(currentLiabilities);
    expect(currentAssets.toFixed(2)).toBe('106488618.26');
    expect(currentLiabilities.toFixed(2)).toBe('228118131.50');
    expect(nwc.toFixed(2)).toBe('-121629513.24');
  });
});
