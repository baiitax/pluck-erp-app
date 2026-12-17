import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Decimal } from 'decimal.js';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  purchaseOrderFindUnique: vi.fn(),
  purchaseOrderFindUniqueOrThrow: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/db', () => ({
  db: {
    purchaseOrder: {
      findUnique: mocks.purchaseOrderFindUnique,
      findUniqueOrThrow: mocks.purchaseOrderFindUniqueOrThrow,
    },
  },
}));

import { buildPackingSlipSheet, buildInvoiceSheet, buildWireTransferSheet } from '@/lib/documents/export-sheets';
import { BAG_TARE_KG } from '@/lib/documents/export-sheet';
import { amountInWords } from '@/lib/amount-in-words';
import { LEGAL_ENTITY_NAME } from '@/lib/brand';

/** The PO the sample papers were drawn from: 26-12897/0. */
function livePo() {
  return {
    id: 'po-1',
    poNumber: '26-12897/0',
    poDate: new Date('2026-04-01T00:00:00.000Z'),
    currency: 'USD',
    qtyKg: new Decimal('44000.000'),
    bagsCount: null,
    bagSizeKg: null,
    unitPrice: new Decimal('4.8500'),
    freightAmount: new Decimal('0.00'),
    totalAmount: new Decimal('213400.00'),
    incoterms: 'FOB',
    status: 'COMPLETED',
    customer: {
      buyerName: 'Buyer',
      companyName: 'Norevo GmbH',
      addressLine1: 'Hamburg',
      addressLine2: null,
      city: 'Hamburg',
      state: null,
      country: 'Germany',
    },
    product: { legacyCode: 'GR-I', name: 'GR-I', grade: 'GR_I' },
    receivingBank: {
      bankName: 'First Bank',
      accountName: 'PLUCK AGRO ALLIED LTD',
      accountNumber: '2047968312',
      swiftCode: 'FBNINGLA',
      sortCode: '011150000',
      intermediaryBank: 'CITIBANK, NEW YORK',
      bankAddress: '35 Marina, Lagos, Nigeria',
      currency: 'USD',
      notes: null,
    },
    // Two dispatches of 880 bags each = 1,760 bags, 2 containers.
    dispatches: [
      { bagsCount: 880, qtyKg: new Decimal('22000.000'), containerNo: null },
      { bagsCount: 880, qtyKg: new Decimal('22000.000'), containerNo: null },
    ],
    approvedBy: { fullName: 'Musaddiq Ado Bala Talle', role: 'DIRECTOR' },
  };
}

describe('export dossier — the worked example on PO 26-12897/0', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.purchaseOrderFindUniqueOrThrow.mockResolvedValue(livePo());
  });

  it('packing slip: 1,760 bags, 2 × 20FT FCL, 44,000.00 KG net, 44,211.20 KG gross at 0.12 KG/bag', async () => {
    const sheet = await buildPackingSlipSheet('po-1');
    expect(BAG_TARE_KG).toBe(0.12);

    const row = sheet.rows[0]!;
    expect(row[2]).toBe('1,760'); // bags
    expect(row[3]).toBe('44,000.00'); // net kg
    expect(row[4]).toBe('44,211.20'); // gross kg = 44,000 + 1,760 × 0.12

    // 44,000 net + 211.2 tare = 44,211.2 kg → 44.211 MT, 44.000 MT net.
    const gross = new Decimal(44000).plus(new Decimal(1760).times(BAG_TARE_KG));
    expect(gross.toFixed(2)).toBe('44211.20');
    expect(sheet.tonnageTotals.net).toBe('44.000 MT');
    expect(sheet.tonnageTotals.gross).toBe('44.211 MT');

    const volume = sheet.summary.find((s) => s.label === 'Total Volume');
    expect(volume?.value).toBe('2 x 20FT FCL');
    expect(sheet.reference).toBe('PLC-EXP-26-12897/0');
  });

  it('invoice: $213,400.00 USD figures and words, invoice ref PLC-26-12897/0', async () => {
    const sheet = await buildInvoiceSheet('po-1');
    expect(sheet.details[0]).toEqual({ label: 'Invoice No:', value: 'PLC-26-12897/0' });
    const grand = sheet.totals.find((t) => t.emphasis === 'grand');
    expect(grand?.value).toBe('$213,400.00');
    expect(sheet.currency).toBe('USD');
    expect(sheet.line.amount).toBe('$213,400.00');
    expect(sheet.totalInWords).toBe('TWO HUNDRED AND THIRTEEN THOUSAND, FOUR HUNDRED US DOLLARS ONLY');
  });

  it('wire instructions: exact receiving-bank coordinates and correspondent bank', async () => {
    const sheet = await buildWireTransferSheet('po-1');
    const byLabel = Object.fromEntries(sheet.coordinates.map((c) => [c.label, c.value]));
    expect(byLabel['CORRESPONDENT BANK']).toBe('CITIBANK, NEW YORK');
    expect(byLabel['BENEFICIARY BANK']).toBe('First Bank');
    expect(byLabel['ACCOUNT NAME']).toBe('PLUCK AGRO ALLIED LTD');
    expect(byLabel['ACCOUNT NUMBER']).toBe('2047968312');
    expect(byLabel['SWIFT / BIC CODE']).toBe('FBNINGLA');
    expect(byLabel['IBAN / SORT CODE']).toBe('011150000');
    expect(byLabel['TOTAL INVOICE VALUE']).toBe('$213,400.00 USD');
    expect(sheet.dateline[1]).toEqual({ label: 'Ref', value: 'PLC/BANK/PO-26-12897/0' });
  });

  it('renders the entity name exactly, never the legacy comma typo', async () => {
    const [inv, pack, wire] = await Promise.all([
      buildInvoiceSheet('po-1'),
      buildPackingSlipSheet('po-1'),
      buildWireTransferSheet('po-1'),
    ]);
    for (const s of [inv, pack, wire]) expect(s.signatory.forLine).toBe(`FOR: ${LEGAL_ENTITY_NAME}`);
    expect(LEGAL_ENTITY_NAME).toBe('PLUCK AGRO ALLIED LIMITED');
    expect(LEGAL_ENTITY_NAME).not.toMatch(/AGRO,\s*ALLIED/);
  });
});

describe('amountInWords', () => {
  it('spells the grand total the way the invoice prints it', () => {
    expect(amountInWords('213400.00', 'USD')).toBe('TWO HUNDRED AND THIRTEEN THOUSAND, FOUR HUNDRED US DOLLARS ONLY');
  });
  it('handles zero, thousands and cents', () => {
    expect(amountInWords('0', 'USD')).toBe('ZERO US DOLLARS ONLY');
    expect(amountInWords('44000', 'USD')).toBe('FORTY-FOUR THOUSAND US DOLLARS ONLY');
    expect(amountInWords('213400.50', 'USD')).toBe('TWO HUNDRED AND THIRTEEN THOUSAND, FOUR HUNDRED US DOLLARS AND FIFTY CENTS ONLY');
    expect(amountInWords('5000', 'NGN')).toBe('FIVE THOUSAND NAIRA ONLY');
  });
});
