/**
 * ============================================================================
 *  LEGACY ETL RULE TESTS — pure cleansing functions
 *  ---------------------------------------------------------------------------
 *  Asserts every anomaly-resolution rule in scripts/etl-legacy.ts using the
 *  exact examples named in the migration brief:
 *
 *    • trailing whitespace ('Abba Kucici ', 'TAJ BANK '), 'MU\'AZU'
 *    • '0000-00-00' + supplier 'NILL' closing stock 4,000 kg clean /
 *      1,350 kg stone gum → opening reconciliations, not raw purchases
 *    • LOG-260105-780 on 2025-08-31 with negative danger/stone gum/grade 3/
 *      unseen loss → production log stays non-negative, deltas reconciled
 *    • credit_sheet −20,000,000.00 on PLC-CRD-8D261F → REFUND (positive
 *      amount, sign −1)
 *    • payment_records payable_id matching Inv-* vs PO refs ('7558',
 *      '7556-000', '7713/000', '26-12897/0', '2026-001', '2026-25-55')
 *    • expense category merge ('Checking & Scaling' / 'Checking & Scalling',
 *      'Repairs and Maintainace', 'Data Subscription' variants, 'Staff -- Welfare ')
 * ============================================================================
 */

import { describe, expect, it } from 'vitest';

import { Decimal } from '@/lib/money';
import {
  buildPayableRefMap,
  buildPoMatcher,
  canonicalCategory,
  classifyLegacyPassword,
  classifyPaymentRecord,
  classifyStockSheetRow,
  cleanText,
  entityKey,
  isZeroOrNullDate,
  legacyDecimal,
  mapLegacyRole,
  mapProductGrade,
  hasExplicitGrade,
  legacyCodeDigits,
  normaliseAdvanceEntry,
  normaliseBcryptPrefix,
  parseLegacyDate,
  recomputePaymentStatus,
  splitDailyLog,
  staffCodeFrom,
  type DailyLogFields,
} from '../scripts/etl-legacy';

// ---------------------------------------------------------------------------
//  1. Text cleaning & master dedup
// ---------------------------------------------------------------------------
describe('ETL — master entity cleansing', () => {
  it('trims trailing whitespace and unescapes PHP backslashes', () => {
    expect(cleanText('Abba Kucici ')).toBe('Abba Kucici');
    expect(cleanText('TAJ BANK ')).toBe('TAJ BANK');
    expect(cleanText("MU\\'AZU")).toBe("MU'AZU");
    expect(cleanText('  Alh  Kabiru   Usman  ')).toBe('Alh Kabiru Usman');
    expect(cleanText('   ')).toBeNull();
    expect(cleanText(null)).toBeNull();
  });

  it('entity keys collapse punctuation/case for dedup', () => {
    expect(entityKey('Abba Kucici ')).toBe(entityKey('ABBA  KUCICI'));
    expect(entityKey("MU'AZU")).toBe(entityKey('Muazu'));
  });

  it('maps legacy role labels deterministically', () => {
    expect(mapLegacyRole('Director')).toBe('DIRECTOR');
    expect(mapLegacyRole('Director -- 2')).toBe('DIRECTOR');
    expect(mapLegacyRole('Head of Department')).toBe('HOD');
    expect(mapLegacyRole('Operation Staff')).toBe('OPERATIONS_STAFF');
    expect(mapLegacyRole('CFO')).toBe('CFO');
    expect(mapLegacyRole('something odd')).toBe('OPERATIONS_STAFF');
  });

  it('classifies legacy passwords and normalises the $2y$ prefix', () => {
    const phpHash = '$2y$10$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ01234';
    const c1 = classifyLegacyPassword(phpHash);
    expect(c1.kind).toBe('BCRYPT_PHP');
    expect(normaliseBcryptPrefix(c1.value).startsWith('$2b$10$')).toBe(true);

    const c2 = classifyLegacyPassword('Password123');
    expect(c2.kind).toBe('PLAINTEXT');
    expect(c2.value).toBe('Password123');

    expect(classifyLegacyPassword('').kind).toBe('EMPTY');
  });

  it('derives a staff code from the legacy code, email or a sequence', () => {
    expect(staffCodeFrom({ staffCode: 'plk-emp-0099' }, 1)).toBe('PLK-EMP-0099');
    expect(staffCodeFrom({ email: 'ibrahim.musa@pluckagro.ng' }, 2)).toBe('PLK-EMP-IBRAHIM.MUSA');
    expect(staffCodeFrom({}, 7)).toBe('PLK-EMP-0007');
  });

  it('maps legacy product labels to the canonical grade enum', () => {
    expect(mapProductGrade('GR-II Special', 'Plck-Prd-0003')).toBe('GR_II_SPECIAL');
    expect(mapProductGrade('Grade 2')).toBe('GR_II');
    expect(mapProductGrade('GR-I')).toBe('GR_I');
    expect(mapProductGrade('Powder', 'PP')).toBe('PP');
  });
});

// ---------------------------------------------------------------------------
//  2. Numeric & date coercion
// ---------------------------------------------------------------------------
describe('ETL — legacy numerics and dates', () => {
  it('coerces separators, currency symbols, parentheses and trailing minus', () => {
    expect(legacyDecimal('20,000,000.00').toFixed(2)).toBe('20000000.00');
    expect(legacyDecimal('-20,000,000.00').toFixed(2)).toBe('-20000000.00');
    expect(legacyDecimal('(1,250.50)').toFixed(2)).toBe('-1250.50');
    expect(legacyDecimal('₦ 4,000.00').toFixed(2)).toBe('4000.00');
    expect(legacyDecimal('1,350-').toFixed(2)).toBe('-1350.00');
    expect(legacyDecimal('').toFixed(2)).toBe('0.00');
    expect(legacyDecimal('NILL').toFixed(2)).toBe('0.00');
  });

  it('throws on unparseable text rather than silently zeroing it', () => {
    expect(() => legacyDecimal('twelve thousand')).toThrow();
  });

  it('detects MySQL zero dates and parses real dates to UTC midnight', () => {
    expect(isZeroOrNullDate('0000-00-00')).toBe(true);
    expect(isZeroOrNullDate('0000-00-00 00:00:00')).toBe(true);
    expect(isZeroOrNullDate(null)).toBe(true);
    expect(isZeroOrNullDate('2025-08-31')).toBe(false);
    expect(parseLegacyDate('2025-08-31').toISOString()).toBe('2025-08-31T00:00:00.000Z');
    expect(parseLegacyDate('31/08/2025').toISOString()).toBe('2025-08-31T00:00:00.000Z');
    expect(() => parseLegacyDate('0000-00-00')).toThrow();
  });
});

// ---------------------------------------------------------------------------
//  3. Zero-date & opening-stock interception
// ---------------------------------------------------------------------------
describe('ETL — opening stock interception (stock_sheet)', () => {
  it('routes "Closing Stock -- Clean" (zero date, supplier NILL) to CLEAN opening, not RAW', () => {
    const cls = classifyStockSheetRow({
      date: '0000-00-00',
      supplierId: 'NILL',
      description: 'Closing Stock -- Clean',
      productName: 'GR-I',
    });
    expect(cls.kind).toBe('OPENING_CLEAN');
    expect(cls.stage).toBe('CLEAN');
  });

  it('routes "Closing Stock -- Stone Gum" to WASTE / STONE_GUM', () => {
    const cls = classifyStockSheetRow({
      date: '0000-00-00',
      supplierId: 'NILL',
      description: 'Closing Stock -- Stone Gum',
      productName: 'GR-I',
    });
    expect(cls.kind).toBe('OPENING_WASTE');
    expect(cls.stage).toBe('WASTE');
    expect(cls.wasteGrade).toBe('STONE_GUM');
  });

  it('a normal dated purchase from a real supplier stays a RAW purchase', () => {
    const cls = classifyStockSheetRow({
      date: '2025-08-01',
      supplierId: 'Plck-Spl-0001',
      description: 'Raw gum delivery',
      productName: 'GR-II',
    });
    expect(cls.kind).toBe('PURCHASE');
    expect(cls.stage).toBe('RAW');
  });

  it('a zero-date row from a real supplier with no closing-stock wording is still a purchase (date fixed elsewhere)', () => {
    const cls = classifyStockSheetRow({
      date: '0000-00-00',
      supplierId: 'Plck-Spl-0001',
      description: 'Supply of raw gum arabic',
    });
    expect(cls.kind).toBe('PURCHASE');
  });
});

// ---------------------------------------------------------------------------
//  4. daily_log_sheet split (LOG-260105-780)
// ---------------------------------------------------------------------------
describe('ETL — daily log negative adjustment split', () => {
  const blank: DailyLogFields = {
    rawQty: new Decimal('0'),
    cleanQty: new Decimal('0'),
    redGumKg: new Decimal(0),
    dangerKg: new Decimal(0),
    stoneGumKg: new Decimal(0),
    tsakiKg: new Decimal(0),
    dustKg: new Decimal(0),
    grade3Kg: new Decimal(0),
    powderKg: new Decimal(0),
    grade2SpecialKg: new Decimal(0),
    unseenLossKg: new Decimal(0),
  };

  it('extracts LOG-260105-780 (2025-08-31) negatives as signed WASTE reconciliations, keeping the log non-negative', () => {
    const split = splitDailyLog(
      {
        ...blank,
        rawQty: new Decimal('0'),
        cleanQty: new Decimal('1200'),
        dangerKg: new Decimal('-45'),
        stoneGumKg: new Decimal('-80'),
        grade3Kg: new Decimal('-200'),
        unseenLossKg: new Decimal('-15'),
        dustKg: new Decimal('10'),
      },
      'LOG-260105-780',
      '2025-08-31',
    );

    expect(split.isAdjustment).toBe(true);
    expect(split.production).toBeNull();

    const byGrade = Object.fromEntries(split.adjustments.map((a) => [a.wasteGrade ?? a.stage, a.adjustmentQtyKg.toFixed(3)]));
    expect(byGrade.CLEAN).toBe('1200.000');
    expect(byGrade.DANGER).toBe('-45.000');
    expect(byGrade.STONE_GUM).toBe('-80.000');
    expect(byGrade.GRADE_3).toBe('-200.000');
    expect(byGrade.UNSEEN_LOSS).toBe('-15.000');
    expect(byGrade.DUST).toBe('10.000');
    expect(split.adjustments.every((a) => a.reason.includes('LOG-260105-780'))).toBe(true);
  });

  it('a production row with one negative cell keeps the production row and reconciles only the negative delta', () => {
    const split = splitDailyLog(
      {
        ...blank,
        rawQty: new Decimal('10000'),
        cleanQty: new Decimal('7800'),
        dustKg: new Decimal('500'),
        grade3Kg: new Decimal('-120'),
      },
      'LOG-X',
      '2025-09-02',
    );
    expect(split.isAdjustment).toBe(false);
    expect(split.production?.rawUsedKg.toFixed(3)).toBe('10000.000');
    expect(split.production?.cleanOutputKg.toFixed(3)).toBe('7800.000');
    expect(split.production?.dustKg.toFixed(3)).toBe('500.000');
    expect(split.production?.grade3Kg.toFixed(3)).toBe('0.000'); // never negative on the log
    expect(split.adjustments).toHaveLength(1);
    expect(split.adjustments[0]?.wasteGrade).toBe('GRADE_3');
    expect(split.adjustments[0]?.adjustmentQtyKg.toFixed(3)).toBe('-120.000');
  });

  it('a clean production row is left untouched', () => {
    const split = splitDailyLog(
      {
        ...blank,
        rawQty: new Decimal('20000'),
        cleanQty: new Decimal('15600'),
        stoneGumKg: new Decimal('800'),
        dustKg: new Decimal('400'),
        unseenLossKg: new Decimal('200'),
      },
      'LOG-OK',
      '2025-09-10',
    );
    expect(split.isAdjustment).toBe(false);
    expect(split.adjustments).toHaveLength(0);
    expect(split.production?.cleanOutputKg.toFixed(3)).toBe('15600.000');
    expect(split.production?.stoneGumKg.toFixed(3)).toBe('800.000');
  });
});

// ---------------------------------------------------------------------------
//  5. Supplier advance clawbacks
// ---------------------------------------------------------------------------
describe('ETL — credit_sheet advance direction', () => {
  it('positive amount → DISBURSEMENT with positive amount', () => {
    const n = normaliseAdvanceEntry(new Decimal('20000000.00'));
    expect(n.entryType).toBe('DISBURSEMENT');
    expect(n.amountNgn.toFixed(2)).toBe('20000000.00');
    expect(n.sign).toBe(1);
    expect(n.signedAmountNgn.toFixed(2)).toBe('20000000.00');
  });

  it('−20,000,000.00 on PLC-CRD-8D261F → REFUND with positive amount and sign −1', () => {
    const n = normaliseAdvanceEntry(new Decimal('-20000000.00'));
    expect(n.entryType).toBe('REFUND');
    expect(n.amountNgn.toFixed(2)).toBe('20000000.00'); // stored positive
    expect(n.sign).toBe(-1);
    expect(n.signedAmountNgn.toFixed(2)).toBe('-20000000.00'); // signed ledger logic
  });

  it('a zero credit row cannot be classified', () => {
    expect(() => normaliseAdvanceEntry(new Decimal(0))).toThrow();
  });
});

// ---------------------------------------------------------------------------
//  6. payment_records forensic split
// ---------------------------------------------------------------------------
describe('ETL — payment_records split (payable settlements vs customer receipts)', () => {
  const payableRefs = buildPayableRefMap([
    { id: 'pay-inv-1', payableRef: 'Inv-2024-001' },
    { id: 'pay-inv-2', payableRef: 'INV-8812' },
  ]);
  const poMatcher = buildPoMatcher([
    { id: 'po-7558', poNumber: '7558' },
    { id: 'po-7556', poNumber: '7556' },
    { id: 'po-7713', poNumber: '7713' },
    { id: 'po-12897', poNumber: '26-12897' },
    { id: 'po-2026-001', poNumber: '2026-001' },
    { id: 'po-25-55', poNumber: '2026-25-55' },
  ]);

  it('matches corporate payable refs (Inv-* / INV-*) case-insensitively', () => {
    expect(classifyPaymentRecord('Inv-2024-001', payableRefs, poMatcher)).toMatchObject({ kind: 'PAYABLE_SETTLEMENT', targetId: 'pay-inv-1' });
    expect(classifyPaymentRecord('inv-2024-001', payableRefs, poMatcher)).toMatchObject({ kind: 'PAYABLE_SETTLEMENT', targetId: 'pay-inv-1' });
    expect(classifyPaymentRecord('INV_8812', payableRefs, poMatcher)).toMatchObject({ kind: 'PAYABLE_SETTLEMENT', targetId: 'pay-inv-2' });
  });

  it('an unmatched Inv-* ref is UNMATCHED, never mis-booked as a PO receipt', () => {
    const c = classifyPaymentRecord('Inv-9999-777', payableRefs, poMatcher);
    expect(c.kind).toBe('UNMATCHED');
  });

  it('matches PO refs with normalised prefixes/suffixes', () => {
    expect(classifyPaymentRecord('7558', payableRefs, poMatcher)).toMatchObject({ kind: 'CUSTOMER_PAYMENT', targetId: 'po-7558', via: 'RAW' });
    expect(classifyPaymentRecord('7556-000', payableRefs, poMatcher)).toMatchObject({ kind: 'CUSTOMER_PAYMENT', targetId: 'po-7556' });
    expect(classifyPaymentRecord('7713/000', payableRefs, poMatcher)).toMatchObject({ kind: 'CUSTOMER_PAYMENT', targetId: 'po-7713' });
    expect(classifyPaymentRecord('26-12897/0', payableRefs, poMatcher)).toMatchObject({ kind: 'CUSTOMER_PAYMENT', targetId: 'po-12897' });
    expect(classifyPaymentRecord('2026-001', payableRefs, poMatcher)).toMatchObject({ kind: 'CUSTOMER_PAYMENT', targetId: 'po-2026-001', via: 'RAW' });
    expect(classifyPaymentRecord('2026-25-55', payableRefs, poMatcher)).toMatchObject({ kind: 'CUSTOMER_PAYMENT', targetId: 'po-25-55', via: 'RAW' });
    expect(classifyPaymentRecord('PO 7558', payableRefs, poMatcher)).toMatchObject({ kind: 'CUSTOMER_PAYMENT', targetId: 'po-7558' });
  });

  it('never collapses look-alike PO numbers that normalise to the same key', () => {
    // Real case: Nexira has POs `CFL261135` (GR-I, 104,500) and `CFL261135-`
    // (GR-II, 27,600). Both normalise to `CFL261135` and both reduce to the
    // digits `261135`, so "last key wins" booked USD 132,100 of receipts
    // against the 27,600 PO and left the 104,500 one looking unpaid.
    const matcher = buildPoMatcher([
      { id: 'po-nexira-gri', poNumber: 'CFL261135' },
      { id: 'po-nexira-grii', poNumber: 'CFL261135-' },
    ]);
    expect(matcher.exact.has('CFL261135')).toBe(false);
    expect(matcher.digits.size).toBe(0);
    expect(classifyPaymentRecord('CFL261135', payableRefs, matcher))
      .toMatchObject({ kind: 'CUSTOMER_PAYMENT', targetId: 'po-nexira-gri', via: 'RAW' });
    expect(classifyPaymentRecord('CFL261135-', payableRefs, matcher))
      .toMatchObject({ kind: 'CUSTOMER_PAYMENT', targetId: 'po-nexira-grii', via: 'RAW' });
  });

  it('an ambiguous suffix-stripped reference is UNMATCHED rather than guessed', () => {
    const matcher = buildPoMatcher([
      { id: 'po-a', poNumber: '9001' },
      { id: 'po-b', poNumber: '9001-000' },
    ]);
    // `9001-000` strips to `9001`, which po-a also owns.
    expect(classifyPaymentRecord('9001-001', payableRefs, matcher).targetId).toBeNull();
  });

  it('an unknown reference is UNMATCHED (no guesswork)', () => {
    expect(classifyPaymentRecord('999999', payableRefs, poMatcher).kind).toBe('UNMATCHED');
    expect(classifyPaymentRecord('', payableRefs, poMatcher).kind).toBe('UNMATCHED');
  });

  it('recomputes PO payment_status from actual receipts', () => {
    expect(recomputePaymentStatus(new Decimal('155732'), [])).toBe('UNPAID');
    expect(recomputePaymentStatus(new Decimal('155732'), [new Decimal('108147')])).toBe('PARTIALLY_PAID');
    expect(recomputePaymentStatus(new Decimal('155732'), [new Decimal('108147'), new Decimal('47585')])).toBe('PAID');
  });
});

// ---------------------------------------------------------------------------
//  7. Expense category normalisation
// ---------------------------------------------------------------------------
describe('ETL — expense category & cost-bucket normalisation', () => {
  it('merges spelling variants into one canonical category', () => {
    expect(canonicalCategory('Checking & Scaling').name).toBe('Checking & Scaling');
    expect(canonicalCategory('Checking & Scalling').name).toBe('Checking & Scaling');
    expect(canonicalCategory('Checking & Scaling').costBucket).toBe('DIRECT_FACTORY');

    expect(canonicalCategory('Repairs and Maintainace').name).toBe('Repairs and Maintenance');
    expect(canonicalCategory('Data Subscription').name).toBe('Data Subscription');
    expect(canonicalCategory('Data Subscription & Bandwidth').name).toBe('Data Subscription');
    expect(canonicalCategory('Data Subscription').costBucket).toBe('ADMIN_OVERHEAD');

    expect(canonicalCategory('Staff -- Welfare ').name).toBe('Staff Welfare');
    expect(canonicalCategory('Staff -- Welfare ').costBucket).toBe('ADMIN_OVERHEAD');
  });

  it('assigns deterministic buckets for logistics, director and revenue-offset', () => {
    expect(canonicalCategory('Transport & Haulage').costBucket).toBe('EXPORT_LOGISTICS');
    expect(canonicalCategory('Port Charges').costBucket).toBe('EXPORT_LOGISTICS');
    expect(canonicalCategory('Director Drawings').costBucket).toBe('DIRECTOR_DRAW');
    expect(canonicalCategory('Waste Sale Proceeds').costBucket).toBe('OTHER_REVENUE_OFFSET');
  });

  it('unknown categories fall back to ADMIN_OVERHEAD with a title-cased name', () => {
    const c = canonicalCategory('miscellaneous items');
    expect(c.name).toBe('Miscellaneous Items');
    expect(c.costBucket).toBe('ADMIN_OVERHEAD');
  });
});

// ---------------------------------------------------------------------------
//  Grade resolution — a product CODE is not a grade
// ---------------------------------------------------------------------------

describe('grade resolution does not invent GR-II', () => {
  it('a product code carries no grade token', () => {
    // mapProductGrade answers GR_II for anything unrecognised. That fallback is
    // how 634,288 kg of GR-I / GR-II / GR-II Special stock was all booked to GR-II.
    expect(mapProductGrade('Plck-Prd-0001')).toBe('GR_II');
    expect(hasExplicitGrade('Plck-Prd-0001')).toBe(false);
  });

  it('real grade labels are recognised', () => {
    for (const label of ['GR-I', 'GR-II', 'GR-II Special', 'Grade 2', 'Grade 1', 'PP']) {
      expect(hasExplicitGrade(label)).toBe(true);
    }
  });

  it('trailing digits let a code resolve against the legacy id', () => {
    expect(legacyCodeDigits('Plck-Prd-0001')).toBe('1');
    expect(legacyCodeDigits('Plck-Prd-0412')).toBe('412');
    expect(legacyCodeDigits('GR-II Special')).toBe(null);
  });
});
