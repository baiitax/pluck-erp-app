/**
 * ============================================================================
 *  LEGACY CLEANSING HELPERS — pure functions behind the MySQL → PostgreSQL ETL
 *  ---------------------------------------------------------------------------
 *  Every rule that decides HOW a legacy row is interpreted lives here as a
 *  pure function so it can be unit-tested without a MySQL server. The ETL
 *  runner (`scripts/etl-mysql-to-pg.ts`) does I/O and orchestration only.
 *
 *  Conventions:
 *    - All money/weight outputs are canonical Decimal strings.
 *    - No `number` arithmetic on money or weight.
 *    - Dates are UTC-midnight `Date`s; MySQL zero dates are rejected loudly.
 * ============================================================================
 */

import { Decimal, toDecimal } from '../src/lib/money.js';

// ---------------------------------------------------------------------------
//  Strings
// ---------------------------------------------------------------------------

/**
 * Trim, collapse internal whitespace and unescape PHP-era backslash escapes
 * (`MU\'AZU` → `MU'AZU`). Returns `null` for empty results so a NOT NULL
 * column fails loudly rather than receiving `''`.
 */
export function cleanText(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  let s = String(raw);
  // PHP mysql_real_escape_string artefacts.
  s = s.replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  s = s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length === 0 ? null : s;
}

/** Like `cleanText` but always returns a string (empty string allowed). */
export function cleanTextOrEmpty(raw: unknown): string {
  return cleanText(raw) ?? '';
}

/** Normalise an email; returns null when it does not look like an address. */
export function cleanEmail(raw: unknown): string | null {
  const s = cleanText(raw);
  if (!s) return null;
  const candidate = s.toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate) ? candidate : null;
}

// ---------------------------------------------------------------------------
//  Dates
// ---------------------------------------------------------------------------

export class LegacyZeroDateError extends Error {
  constructor(raw: unknown) {
    super(`Legacy zero/invalid date: ${JSON.stringify(String(raw))}`);
    this.name = 'LegacyZeroDateError';
  }
}

const ZERO_DATE = /^(0000-00-00|0000-00-00 00:00:00|0000-00-00T00:00:00\.?0*Z?|null|)$/i;

/** TRUE for MySQL zero dates and SQL NULL — the rows that must be intercepted. */
export function isZeroOrNullDate(raw: unknown): boolean {
  if (raw === null || raw === undefined) return true;
  if (raw instanceof Date) return Number.isNaN(raw.getTime());
  return ZERO_DATE.test(String(raw).trim());
}

/**
 * Parse a legacy date string (`YYYY-MM-DD`, `DD/MM/YYYY`, `YYYY-MM-DD HH:mm:ss`,
 * ISO timestamps) into a UTC-midnight Date. Throws `LegacyZeroDateError` for
 * zero/NULL dates — callers intercept those before calling.
 */
export function parseLegacyDate(raw: unknown): Date {
  if (isZeroOrNullDate(raw)) throw new LegacyZeroDateError(raw);
  if (raw instanceof Date) {
    return new Date(Date.UTC(raw.getUTCFullYear(), raw.getUTCMonth(), raw.getUTCDate()));
  }
  const s = String(raw).trim();

  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return assertValidDate(Number(m[1]), Number(m[2]), Number(m[3]), raw);

  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/.exec(s);
  if (m) return assertValidDate(Number(m[3]), Number(m[2]), Number(m[1]), raw);

  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new LegacyZeroDateError(raw);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function assertValidDate(y: number, mo: number, d: number, raw: unknown): Date {
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) {
    throw new LegacyZeroDateError(raw);
  }
  return date;
}

// ---------------------------------------------------------------------------
//  Numeric coercion (legacy values arrive as strings with separators/commas)
// ---------------------------------------------------------------------------

/**
 * Coerce a legacy numeric cell to a Decimal. Handles thousands separators,
 * currency prefixes (`₦`, `$`, `NGN`), trailing minus signs, parenthesised
 * negatives and empty cells (→ 0). Throws on unparseable text so a corrupt
 * amount fails the run rather than being silently zeroed.
 */
export function legacyDecimal(raw: unknown): Decimal {
  if (raw === null || raw === undefined || raw === '') return new Decimal(0);
  if (raw instanceof Decimal) return raw;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return new Decimal(0);
    return new Decimal(raw.toFixed(6));
  }
  let s = String(raw).trim();
  if (s === '' || /^(null|nil|nill|none|-|—)$/i.test(s)) return new Decimal(0);

  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[₦$£€]/g, '').replace(/\b(NGN|USD|NGN\.|USD\.)\b/gi, '').trim();
  if (s.endsWith('-')) {
    negative = !negative;
    s = s.slice(0, -1).trim();
  }
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1).trim();
  }
  s = s.replace(/,/g, '').replace(/\s+/g, '');
  if (s === '') return new Decimal(0);

  let value: Decimal;
  try {
    value = new Decimal(s);
  } catch {
    throw new Error(`[etl] Unparseable legacy numeric value: ${JSON.stringify(String(raw))}`);
  }
  return negative ? value.negated() : value;
}

// ---------------------------------------------------------------------------
//  Staff → users
// ---------------------------------------------------------------------------

export type MappedRole = 'DIRECTOR' | 'CFO' | 'HOD' | 'OPERATIONS_STAFF';

/**
 * Deterministic legacy role mapping:
 *   'Director' / 'Director -- 2' / 'Managing Director' → DIRECTOR
 *   'Head of Department' / 'HOD'                       → HOD
 *   'Operation Staff' / 'Operations Staff' / 'Staff'   → OPERATIONS_STAFF
 *   'CFO' / 'Chief Financial Officer'                  → CFO
 * Anything unrecognised falls to OPERATIONS_STAFF (least privilege).
 */
export function mapLegacyRole(raw: unknown): MappedRole {
  const s = cleanTextOrEmpty(raw).toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  if (s === '') return 'OPERATIONS_STAFF';
  if (s.includes('director') && !s.includes('assistant')) return 'DIRECTOR';
  if (s === 'cfo' || s.includes('chief financial') || s.includes('finance director')) return 'CFO';
  if (s.includes('head of department') || s === 'hod' || s.includes('head, ') || s.startsWith('head of ')) return 'HOD';
  return 'OPERATIONS_STAFF';
}

export type PasswordKind = 'BCRYPT_PHP' | 'BCRYPT_NODE' | 'PLAINTEXT' | 'EMPTY';

/** Classify a legacy password cell. */
export function classifyLegacyPassword(raw: unknown): { kind: PasswordKind; value: string } {
  const value = raw === null || raw === undefined ? '' : String(raw);
  if (value.trim() === '') return { kind: 'EMPTY', value: '' };
  if (/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(value)) {
    return { kind: value.startsWith('$2y$') ? 'BCRYPT_PHP' : 'BCRYPT_NODE', value };
  }
  return { kind: 'PLAINTEXT', value };
}

/** `$2y$10$…` → `$2b$10$…` (Node-compatible bcrypt prefix). */
export function normaliseBcryptPrefix(hash: string): string {
  return hash.replace(/^\$2y\$/, '$2b$');
}

/** Deterministic staff code when the legacy table has none. */
export function staffCodeFrom(row: { staffCode?: unknown; id?: unknown; email?: unknown }, fallbackSeq: number): string {
  const code = cleanText(row.staffCode);
  if (code) return code.toUpperCase().replace(/\s+/g, '-').slice(0, 32);
  const email = cleanText(row.email);
  if (email && email.includes('@')) return `PLK-EMP-${email.split('@')[0]!.toUpperCase().slice(0, 12)}`;
  return `PLK-EMP-${String(fallbackSeq).padStart(4, '0')}`;
}

/** Synthesise a unique, valid email when the legacy row has none. */
export function fallbackEmail(staffCode: string, name: string, taken: ReadonlySet<string>): string {
  const slug = cleanTextOrEmpty(name).toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 30) || 'staff';
  let candidate = `${slug}@pluckagro.ng`;
  let i = 1;
  while (taken.has(candidate)) {
    candidate = `${slug}${++i}@pluckagro.ng`;
  }
  void staffCode;
  return candidate;
}

// ---------------------------------------------------------------------------
//  Products & grades
// ---------------------------------------------------------------------------

export type ProductGradeCode = 'GR_I' | 'GR_II' | 'PP' | 'GR_II_SPECIAL';

/**
 * Map a legacy product label to the canonical grade enum.
 * Checked most-specific first so "GR-II Special" never collapses to GR_II.
 */
export function mapProductGrade(rawName: unknown, rawCode?: unknown): ProductGradeCode {
  const hay = `${cleanTextOrEmpty(rawName)} ${cleanTextOrEmpty(rawCode)}`.toUpperCase();
  if (/GR[\s_-]*II[\s_-]*SPECIAL|GRADE[\s_-]*2[\s_-]*SPECIAL|G2S/.test(hay)) return 'GR_II_SPECIAL';
  if (/GR[\s_-]*II\b|GRADE[\s_-]*2\b|GRADE[\s_-]*II\b/.test(hay)) return 'GR_II';
  if (/GR[\s_-]*I\b|GRADE[\s_-]*1\b|GRADE[\s_-]*I\b|HASHAB/.test(hay)) return 'GR_I';
  if (/\bPP\b|POWDER/.test(hay)) return 'PP';
  return 'GR_II';
}

/**
 * Does the text actually name a grade? `mapProductGrade` falls back to GR_II for
 * anything it does not recognise, which is fine for display but dangerous when
 * mapping data: a product *code* ("Plck-Prd-0001") has no grade in it, so the
 * fallback silently booked 634,288 kg of stock — every grade — onto GR-II.
 * Callers that must not guess should gate on this first.
 */
export function hasExplicitGrade(...parts: unknown[]): boolean {
  const hay = parts.map((p) => cleanTextOrEmpty(p)).join(' ').toUpperCase();
  return /GR[\s_-]*II[\s_-]*SPECIAL|GRADE[\s_-]*2[\s_-]*SPECIAL|G2S|GR[\s_-]*II\b|GRADE[\s_-]*2\b|GRADE[\s_-]*II\b|GR[\s_-]*I\b|GRADE[\s_-]*1\b|GRADE[\s_-]*I\b|HASHAB|\bPP\b|POWDER/.test(
    hay,
  );
}

/** Trailing digits of a legacy product code: "Plck-Prd-0001" -> "1". */
export function legacyCodeDigits(raw: unknown): string | null {
  const m = cleanTextOrEmpty(raw).match(/(\d+)\s*$/);
  return m ? String(Number(m[1])) : null;
}

/** Canonical product display name from a grade. */
export function productNameForGrade(grade: ProductGradeCode): string {
  switch (grade) {
    case 'GR_I':
      return 'Gum Arabic — Grade I';
    case 'GR_II':
      return 'Gum Arabic — Grade II';
    case 'GR_II_SPECIAL':
      return 'Gum Arabic — Grade II Special';
    case 'PP':
      return 'Gum Arabic — Powder (PP)';
  }
}

// ---------------------------------------------------------------------------
//  Standing-data classification (stock_sheet)
// ---------------------------------------------------------------------------

export type StockSheetKind = 'PURCHASE' | 'OPENING_CLEAN' | 'OPENING_WASTE';

export interface StockSheetClass {
  kind: StockSheetKind;
  /** Stage the row posts to. */
  stage: 'RAW' | 'CLEAN' | 'WASTE';
  /** By-product grade for WASTE opening rows. */
  wasteGrade?: 'STONE_GUM' | 'GRADE_3' | 'RED_GUM' | 'DANGER' | 'TSAKI' | 'DUST' | 'POWDER' | 'GRADE_2_SPECIAL' | 'UNSEEN_LOSS';
}

export const OPENING_STOCK_DATE = new Date(Date.UTC(2024, 11, 31));

const WASTE_KEYWORDS: ReadonlyArray<{ re: RegExp; grade: NonNullable<StockSheetClass['wasteGrade']> }> = [
  { re: /stone\s*gum/i, grade: 'STONE_GUM' },
  { re: /red\s*gum/i, grade: 'RED_GUM' },
  { re: /danger/i, grade: 'DANGER' },
  { re: /tsaki/i, grade: 'TSAKI' },
  { re: /dust/i, grade: 'DUST' },
  { re: /grade[\s_-]*3/i, grade: 'GRADE_3' },
  { re: /powder/i, grade: 'POWDER' },
  { re: /grade[\s_-]*2[\s_-]*special/i, grade: 'GRADE_2_SPECIAL' },
  { re: /unseen/i, grade: 'UNSEEN_LOSS' },
];

/**
 * Decide what a `stock_sheet` row really is.
 *
 * A row is an OPENING BALANCE when its supplier is the legacy sentinel
 * `'NILL'` / `NULL` AND/OR its date is the MySQL zero date `'0000-00-00'`.
 * Such rows are NOT raw purchases — they are closing/opening stock counts
 * that would distort raw purchase totals:
 *
 *   "Closing Stock -- Clean"       → CLEAN stage opening  (e.g. 4,000 kg)
 *   "Closing Stock -- Stone Gum"   → WASTE / STONE_GUM    (e.g. 1,350 kg)
 *   any other named by-product     → WASTE / <grade>
 *
 * Everything else is a genuine RAW purchase.
 */
export function classifyStockSheetRow(row: {
  date?: unknown;
  supplierId?: unknown;
  description?: unknown;
  productName?: unknown;
}): StockSheetClass {
  const supplier = cleanTextOrEmpty(row.supplierId).toUpperCase();
  const zeroDate = isZeroOrNullDate(row.date);
  const isSentinelSupplier = supplier === 'NILL' || supplier === 'NULL' || supplier === 'NIL' || supplier === 'NONE';
  const label = `${cleanTextOrEmpty(row.description)} ${cleanTextOrEmpty(row.productName)}`;

  if (!(zeroDate || isSentinelSupplier) || !/closing stock|opening stock|stock\s*(count|balance)/i.test(label)) {
    return { kind: 'PURCHASE', stage: 'RAW' };
  }

  if (/clean/i.test(label) && !WASTE_KEYWORDS.some((w) => w.re.test(label))) {
    return { kind: 'OPENING_CLEAN', stage: 'CLEAN' };
  }
  for (const w of WASTE_KEYWORDS) {
    if (w.re.test(label)) return { kind: 'OPENING_WASTE', stage: 'WASTE', wasteGrade: w.grade };
  }
  return { kind: 'OPENING_CLEAN', stage: 'CLEAN' };
}

// ---------------------------------------------------------------------------
//  daily_log_sheet → cleaning log vs reconciliation split
// ---------------------------------------------------------------------------

export const WASTE_FIELD_TO_GRADE = {
  redGumKg: 'RED_GUM',
  dangerKg: 'DANGER',
  stoneGumKg: 'STONE_GUM',
  tsakiKg: 'TSAKI',
  dustKg: 'DUST',
  grade3Kg: 'GRADE_3',
  powderKg: 'POWDER',
  grade2SpecialKg: 'GRADE_2_SPECIAL',
  unseenLossKg: 'UNSEEN_LOSS',
} as const;

export type WasteField = keyof typeof WASTE_FIELD_TO_GRADE;

export type WasteGradeCode = (typeof WASTE_FIELD_TO_GRADE)[WasteField];

export interface DailyLogFields {
  rawQty: Decimal;
  cleanQty: Decimal;
  redGumKg: Decimal;
  dangerKg: Decimal;
  stoneGumKg: Decimal;
  tsakiKg: Decimal;
  dustKg: Decimal;
  grade3Kg: Decimal;
  powderKg: Decimal;
  grade2SpecialKg: Decimal;
  unseenLossKg: Decimal;
}

export interface DailyLogSplit {
  /** True when this row is a manual adjustment, not a production run. */
  isAdjustment: boolean;
  /** Clean, non-negative production row (null when the row is a pure adjustment). */
  production: {
    rawUsedKg: Decimal;
    cleanOutputKg: Decimal;
    redGumKg: Decimal;
    dangerKg: Decimal;
    stoneGumKg: Decimal;
    tsakiKg: Decimal;
    dustKg: Decimal;
    grade3Kg: Decimal;
    powderKg: Decimal;
    grade2SpecialKg: Decimal;
    unseenLossKg: Decimal;
  } | null;
  /** Signed deltas routed to stock_reconciliations. */
  adjustments: Array<{
    stage: 'CLEAN' | 'WASTE';
    wasteGrade?: WasteGradeCode;
    adjustmentQtyKg: Decimal;
    reason: string;
  }>;
}

/**
 * Split one legacy `daily_log_sheet` row.
 *
 * Rule A — manual reconciliation rows: `rawQty === 0`. The whole row is an
 * adjustment: a non-zero clean figure → CLEAN reconciliation; each non-zero
 * by-product column → WASTE reconciliation for that grade (signed).
 *
 * Rule B — production rows with a negative by-product cell (e.g. the legacy
 * `LOG-260105-780` manual correction with negative danger, stone gum, grade-3
 * and unseen). The negative cells are stripped from the production log and
 * posted as signed WASTE reconciliations; the remaining non-negative cells
 * stay as the production log. The log therefore NEVER carries a negative KG.
 */
export function splitDailyLog(row: DailyLogFields, logRef: string, productionDate: string): DailyLogSplit {
  const fields: WasteField[] = [
    'redGumKg',
    'dangerKg',
    'stoneGumKg',
    'tsakiKg',
    'dustKg',
    'grade3Kg',
    'powderKg',
    'grade2SpecialKg',
    'unseenLossKg',
  ];

  const anyNegative = fields.some((f) => row[f].lt(0));
  const rawIsZero = row.rawQty.isZero();

  if (rawIsZero) {
    const adjustments: DailyLogSplit['adjustments'] = [];
    if (!row.cleanQty.isZero()) {
      adjustments.push({
        stage: 'CLEAN',
        adjustmentQtyKg: row.cleanQty,
        reason: `Legacy manual reconciliation ${logRef} (${productionDate}): clean-stock adjustment carried over from daily_log_sheet. Source row has raw_qty = 0.`,
      });
    }
    for (const f of fields) {
      const qty = row[f];
      if (qty.isZero()) continue;
      adjustments.push({
        stage: 'WASTE',
        wasteGrade: WASTE_FIELD_TO_GRADE[f],
        adjustmentQtyKg: qty,
        reason: `Legacy manual reconciliation ${logRef} (${productionDate}): ${WASTE_FIELD_TO_GRADE[f]} adjustment carried over from daily_log_sheet. Source row has raw_qty = 0.`,
      });
    }
    return { isAdjustment: true, production: null, adjustments };
  }

  if (!anyNegative) {
    return {
      isAdjustment: false,
      production: {
        rawUsedKg: row.rawQty,
        cleanOutputKg: Decimal.max(0, row.cleanQty),
        redGumKg: row.redGumKg,
        dangerKg: row.dangerKg,
        stoneGumKg: row.stoneGumKg,
        tsakiKg: row.tsakiKg,
        dustKg: row.dustKg,
        grade3Kg: row.grade3Kg,
        powderKg: row.powderKg,
        grade2SpecialKg: row.grade2SpecialKg,
        unseenLossKg: row.unseenLossKg,
      },
      adjustments: [],
    };
  }

  // Rule B: split negatives out, keep the row's production side.
  const adjustments: DailyLogSplit['adjustments'] = [];
  for (const f of fields) {
    if (row[f].lt(0)) {
      adjustments.push({
        stage: 'WASTE',
        wasteGrade: WASTE_FIELD_TO_GRADE[f],
        adjustmentQtyKg: row[f],
        reason: `Legacy manual correction ${logRef} (${productionDate}): negative ${WASTE_FIELD_TO_GRADE[f]} delta extracted from daily_log_sheet; production log keeps non-negative weights only.`,
      });
    }
  }
  if (row.cleanQty.lt(0)) {
    adjustments.push({
      stage: 'CLEAN',
      adjustmentQtyKg: row.cleanQty,
      reason: `Legacy manual correction ${logRef} (${productionDate}): negative clean delta extracted from daily_log_sheet.`,
    });
  }

  const clamp0 = (d: Decimal) => (d.lt(0) ? new Decimal(0) : d);
  return {
    isAdjustment: false,
    production: {
      rawUsedKg: row.rawQty,
      cleanOutputKg: clamp0(row.cleanQty),
      redGumKg: clamp0(row.redGumKg),
      dangerKg: clamp0(row.dangerKg),
      stoneGumKg: clamp0(row.stoneGumKg),
      tsakiKg: clamp0(row.tsakiKg),
      dustKg: clamp0(row.dustKg),
      grade3Kg: clamp0(row.grade3Kg),
      powderKg: clamp0(row.powderKg),
      grade2SpecialKg: clamp0(row.grade2SpecialKg),
      unseenLossKg: clamp0(row.unseenLossKg),
    },
    adjustments,
  };
}

// ---------------------------------------------------------------------------
//  credit_sheet → supplier_advances
// ---------------------------------------------------------------------------

/**
 * Signed legacy amount → advance entry.
 *   amount > 0 → DISBURSEMENT with positive amount
 *   amount < 0 → REFUND with a positive `amountNgn` and `sign = -1`
 *                (ledger logic: signed = amount × sign)
 */
export function normaliseAdvanceEntry(rawAmount: Decimal): {
  entryType: 'DISBURSEMENT' | 'REFUND';
  amountNgn: Decimal;
  sign: 1 | -1;
  signedAmountNgn: Decimal;
} {
  if (rawAmount.gt(0)) {
    return { entryType: 'DISBURSEMENT', amountNgn: rawAmount, sign: 1, signedAmountNgn: rawAmount };
  }
  if (rawAmount.lt(0)) {
    return { entryType: 'REFUND', amountNgn: rawAmount.abs(), sign: -1, signedAmountNgn: rawAmount };
  }
  throw new Error('[etl] credit_sheet row carries a zero amount — cannot classify as DISBURSEMENT or REFUND.');
}

/** Apply the sign convention when summing advances for a balance. */
export function signedAdvanceAmount(entryType: 'DISBURSEMENT' | 'REFUND' | 'ADJUSTMENT', amountNgn: unknown): Decimal {
  const amt = legacyDecimal(amountNgn);
  if (entryType === 'REFUND') return amt.negated();
  return amt;
}

// ---------------------------------------------------------------------------
//  payment_records → payable_settlements vs customer_payments
// ---------------------------------------------------------------------------

/** Strip a legacy PO reference to a comparable token. */
export function normalizePoNumber(raw: unknown): string {
  return cleanTextOrEmpty(raw)
    .toUpperCase()
    .replace(/^PO[\s_-]*/, '')
    .replace(/[\s/]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Digits-only view (`7556-000` → `7556000`, `7556/000` → `7556000`). */
export function poDigits(raw: unknown): string {
  return cleanTextOrEmpty(raw).replace(/\D+/g, '');
}

/**
 * Strip a legacy `/000`, `-000`, `/0`, `-0000` audit suffix used by the old
 * receipt sheet to mean "instalment n of PO x".
 */
export function stripPoSuffix(raw: unknown): string {
  return normalizePoNumber(raw).replace(/[-/](0{1,4})$/, '');
}

/**
 * Candidate references a legacy `payment_records.payable_id` might be:
 *  - a corporate payable ref (`Inv-…`, `INV-…`) → payable settlement
 *  - a PO number, possibly with a `/000` suffix or a bare numeric tail.
 */
export interface PoMatcher {
  /** verbatim (upper-cased, trimmed) PO number → po id — highest confidence */
  raw: ReadonlyMap<string, string>;
  /** exact normalised PO number → po id */
  exact: ReadonlyMap<string, string>;
  /** suffix-stripped normalised PO number → po id */
  stripped: ReadonlyMap<string, string>;
  /** digits-only PO number → po id (unique matches only) */
  digits: ReadonlyMap<string, string>;
}

export function buildPoMatcher(pos: ReadonlyArray<{ id: string; poNumber: string }>): PoMatcher {
  const raw = new Map<string, string>();
  const exact = new Map<string, string>();
  const stripped = new Map<string, string>();
  const ambiguous = new Set<string>();
  const digitCounts = new Map<string, string[]>();

  /**
   * Record `key -> id`, but DROP the key as soon as two POs claim it.
   *
   * Legacy numbers collide once normalised: `CFL261135` and `CFL261135-` both
   * reduce to `CFL261135` (`normalizePoNumber` strips the trailing separator),
   * and `poDigits` reduces both to `261135`. Keeping "last one wins" silently
   * assigned every Nexira receipt to whichever PO happened to be indexed last,
   * which is exactly how ₦145m of receipts landed on a 27.6k PO. An ambiguous
   * key must resolve to nothing so the payment is reported for review.
   */
  const record = (map: Map<string, string>, key: string, id: string): void => {
    if (ambiguous.has(`${map === exact ? 'E' : map === stripped ? 'S' : 'R'}:${key}`)) return;
    const existing = map.get(key);
    if (existing === undefined) {
      map.set(key, id);
      return;
    }
    if (existing !== id) {
      map.delete(key);
      ambiguous.add(`${map === exact ? 'E' : map === stripped ? 'S' : 'R'}:${key}`);
    }
  };

  for (const po of pos) {
    record(raw, cleanTextOrEmpty(po.poNumber).toUpperCase(), po.id);
    record(exact, normalizePoNumber(po.poNumber), po.id);
    record(stripped, stripPoSuffix(po.poNumber), po.id);
    const d = poDigits(po.poNumber);
    if (d) digitCounts.set(d, [...(digitCounts.get(d) ?? []), po.id]);
  }
  const digits = new Map<string, string>();
  for (const [d, ids] of digitCounts) {
    if (ids.length === 1) digits.set(d, ids[0]!);
  }
  return { raw, exact, stripped, digits };
}

export interface PaymentClassification<P = string> {
  kind: 'PAYABLE_SETTLEMENT' | 'CUSTOMER_PAYMENT' | 'UNMATCHED';
  targetId: string | null;
  /** How the match was made — recorded in the audit trail. */
  via: 'RAW' | 'EXACT' | 'STRIPPED' | 'DIGITS' | 'PAYABLE_REF' | 'NONE';
  raw: P;
}

/**
 * Decide whether a `payment_records` row repays a corporate payable (NGN
 * investor debt) or a customer PO receipt (USD/NGN trade).
 *
 *  1. `payable_id` matches a corporate payable ref (`Inv-*` / `INV-*`,
 *     case-insensitive, exact or dot/slash-normalised) → PAYABLE_SETTLEMENT.
 *  2. Otherwise try the PO matcher (exact → suffix-stripped → digits-only).
 *  3. Still nothing → UNMATCHED (the runner reports it; it never guesses).
 */
export function classifyPaymentRecord(
  payableId: unknown,
  payableRefs: ReadonlyMap<string, string>,
  poMatcher: PoMatcher,
): PaymentClassification {
  const raw = cleanTextOrEmpty(payableId);
  if (raw === '') return { kind: 'UNMATCHED', targetId: null, via: 'NONE', raw };

  const upper = raw.toUpperCase();
  const compact = upper.replace(/[\s._/-]+/g, '');

  // 1. Corporate payable ref.
  const payableHit = payableRefs.get(upper) ?? payableRefs.get(compact);
  if (payableHit) return { kind: 'PAYABLE_SETTLEMENT', targetId: payableHit, via: 'PAYABLE_REF', raw };

  // 1b. Looks like an invoice ref but no payable matched → do NOT treat as a PO.
  if (/^INV[\s._/-]?\d/i.test(raw)) return { kind: 'UNMATCHED', targetId: null, via: 'NONE', raw };

  // 2. PO number candidates. Try the verbatim number first: it is the only
  //    form that distinguishes `CFL261135` from `CFL261135-`.
  const verbatim = poMatcher.raw.get(cleanTextOrEmpty(raw).toUpperCase());
  if (verbatim) return { kind: 'CUSTOMER_PAYMENT', targetId: verbatim, via: 'RAW', raw };

  const norm = normalizePoNumber(raw);
  const exact = poMatcher.exact.get(norm);
  if (exact) return { kind: 'CUSTOMER_PAYMENT', targetId: exact, via: 'EXACT', raw };

  const stripped = poMatcher.stripped.get(stripPoSuffix(raw));
  if (stripped) return { kind: 'CUSTOMER_PAYMENT', targetId: stripped, via: 'STRIPPED', raw };

  const digits = poDigits(raw);
  if (digits) {
    const hit = poMatcher.digits.get(digits);
    if (hit) return { kind: 'CUSTOMER_PAYMENT', targetId: hit, via: 'DIGITS', raw };
  }

  return { kind: 'UNMATCHED', targetId: null, via: 'NONE', raw };
}

/** Build the corporate-payable ref lookup (normalised → id). */
export function buildPayableRefMap(refs: ReadonlyArray<{ id: string; payableRef: string }>): Map<string, string> {
  const map = new Map<string, string>();
  for (const r of refs) {
    const upper = r.payableRef.toUpperCase();
    map.set(upper, r.id);
    map.set(upper.replace(/[\s._/-]+/g, ''), r.id);
  }
  return map;
}

/** Recompute PO payment status from receipts in the PO's own currency. */
export function recomputePaymentStatus(
  totalAmount: Decimal,
  receiptsInPoCurrency: ReadonlyArray<Decimal>,
): 'UNPAID' | 'PARTIALLY_PAID' | 'PAID' {
  let paid = new Decimal(0);
  for (const r of receiptsInPoCurrency) paid = paid.plus(r);
  if (paid.gte(totalAmount) && totalAmount.gt(0)) return 'PAID';
  if (paid.gt(0)) return 'PARTIALLY_PAID';
  return 'UNPAID';
}

// ---------------------------------------------------------------------------
//  Expense categories & cost buckets
// ---------------------------------------------------------------------------

/** Canonical category spellings; keys are lower-cased squashed variants. */
export const CATEGORY_ALIASES: ReadonlyArray<{ pattern: RegExp; canonical: string; bucket: CostBucketName }> = [
  { pattern: /^checking\s*(&|and)\s*scal(l)?ing$/i, canonical: 'Checking & Scaling', bucket: 'DIRECT_FACTORY' },
  { pattern: /^cleaning(\s*(&|and)\s*grading)?$/i, canonical: 'Cleaning & Grading', bucket: 'DIRECT_FACTORY' },
  { pattern: /^sack|packaging|bagging/i, canonical: 'Sacks & Packaging', bucket: 'DIRECT_FACTORY' },
  { pattern: /repairs?\s*(and|&)\s*maintain/i, canonical: 'Repairs and Maintenance', bucket: 'DIRECT_FACTORY' },
  { pattern: /^data\s*subscription/i, canonical: 'Data Subscription', bucket: 'ADMIN_OVERHEAD' },
  { pattern: /^staff\s*(--|-|–)?\s*welfare/i, canonical: 'Staff Welfare', bucket: 'ADMIN_OVERHEAD' },
  { pattern: /diesel|fuel|fueling|fuelling/i, canonical: 'Fuel & Diesel', bucket: 'DIRECT_FACTORY' },
  { pattern: /transport|haulage|truck|carriage/i, canonical: 'Transport & Haulage', bucket: 'EXPORT_LOGISTICS' },
  { pattern: /export\s*(charges|documentation|logistics)/i, canonical: 'Export Charges', bucket: 'EXPORT_LOGISTICS' },
  { pattern: /port\s*(charges|handling)|terminal|shipping/i, canonical: 'Port & Shipping Charges', bucket: 'EXPORT_LOGISTICS' },
  { pattern: /director/i, canonical: 'Director Drawings', bucket: 'DIRECTOR_DRAW' },
  { pattern: /bank\s*charge|commission|levy/i, canonical: 'Bank Charges', bucket: 'ADMIN_OVERHEAD' },
  { pattern: /salary|salaries|wages|payroll/i, canonical: 'Salaries & Wages', bucket: 'ADMIN_OVERHEAD' },
  { pattern: /rent|rate/i, canonical: 'Rent & Rates', bucket: 'ADMIN_OVERHEAD' },
  { pattern: /waste\s*sale|by[\s-]*product/i, canonical: 'Waste Sale Proceeds', bucket: 'OTHER_REVENUE_OFFSET' },
  { pattern: /electric|power|light/i, canonical: 'Power & Electricity', bucket: 'DIRECT_FACTORY' },
  { pattern: /water/i, canonical: 'Water Supply', bucket: 'DIRECT_FACTORY' },
  { pattern: /supervis/i, canonical: 'Supervision', bucket: 'DIRECT_FACTORY' },
  { pattern: /loading|offloading/i, canonical: 'Loading & Offloading', bucket: 'DIRECT_FACTORY' },
  { pattern: /escort|security/i, canonical: 'Escort & Security', bucket: 'EXPORT_LOGISTICS' },
];

export type CostBucketName =
  | 'DIRECT_FACTORY'
  | 'EXPORT_LOGISTICS'
  | 'ADMIN_OVERHEAD'
  | 'DIRECTOR_DRAW'
  | 'OTHER_REVENUE_OFFSET';

/** Squash a category label for duplicate detection. */
export function squashCategory(raw: unknown): string {
  return cleanTextOrEmpty(raw).toLowerCase().replace(/[\s_-]+/g, ' ').replace(/[^a-z0-9& ]/g, '').trim();
}

/**
 * Map a raw legacy category name to its canonical name and CostBucket.
 * Unknown names keep a title-cased version of the cleaned label and land in
 * ADMIN_OVERHEAD (the conservative "not a product cost" bucket).
 */
export function canonicalCategory(raw: unknown): { name: string; costBucket: CostBucketName; normalised: boolean } {
  const cleaned = cleanText(raw);
  if (!cleaned) return { name: 'Uncategorised', costBucket: 'ADMIN_OVERHEAD', normalised: true };

  const squashed = squashCategory(cleaned);
  for (const alias of CATEGORY_ALIASES) {
    if (alias.pattern.test(squashed)) {
      return { name: alias.canonical, costBucket: alias.bucket, normalised: alias.canonical !== cleaned };
    }
  }
  const title = cleaned
    .toLowerCase()
    .replace(/\b([a-z])/g, (_m, c: string) => c.toUpperCase())
    .replace(/\s+/g, ' ')
    .trim();
  return { name: title, costBucket: 'ADMIN_OVERHEAD', normalised: title !== cleaned };
}

/** Logistics expense rows are always EXPORT_LOGISTICS regardless of category. */
export function bucketForLogisticsCategory(raw: unknown): CostBucketName {
  const s = squashCategory(raw);
  if (/director/.test(s)) return 'DIRECTOR_DRAW';
  return 'EXPORT_LOGISTICS';
}

// ---------------------------------------------------------------------------
//  Supplier / customer identity
// ---------------------------------------------------------------------------

/** Case/punctuation-insensitive key used to deduplicate master names. */
export function entityKey(raw: unknown): string {
  return cleanTextOrEmpty(raw)
    .toLowerCase()
    .replace(/[''`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A supplier name referenced by a transaction but absent from the master
 * (e.g. `'Manuwa - NO Credit'`, `'Alh Kabiru Usman Sara -- B4 CR'`,
 * `'Recociliation'`) — the ETL auto-registers these so foreign keys hold.
 */
export function isOrphanSupplierReference(raw: unknown): boolean {
  const s = cleanText(raw);
  if (!s) return false;
  const upper = s.toUpperCase();
  return !['NILL', 'NULL', 'NIL', 'NONE', 'N/A', 'NA', '-', '—'].includes(upper);
}

/** Mint a deterministic legacy code for an auto-registered orphan supplier. */
export function orphanSupplierCode(name: string, seq: number): string {
  const initials = cleanTextOrEmpty(name)
    .split(/\s+/)
    .filter((w) => /^[A-Za-z]/.test(w))
    .slice(0, 3)
    .map((w) => w[0]!.toUpperCase())
    .join('');
  return `Plck-Spl-ORPH-${initials || 'X'}${String(seq).padStart(3, '0')}`;
}

/** Mint a deterministic legacy code when the legacy master row has none. */
export function mintLegacyCode(prefix: string, seq: number): string {
  return `${prefix}-${String(seq).padStart(4, '0')}`;
}

/** Total waste KG across the eight physical by-product columns (excludes unseen). */
export function physicalWasteKg(f: Omit<DailyLogFields, 'rawQty' | 'cleanQty' | 'unseenLossKg'>): Decimal {
  return f.redGumKg
    .plus(f.dangerKg)
    .plus(f.stoneGumKg)
    .plus(f.tsakiKg)
    .plus(f.dustKg)
    .plus(f.grade3Kg)
    .plus(f.powderKg)
    .plus(f.grade2SpecialKg);
}

/** Format helper for logging. */
export function fmt(d: Decimal): string {
  return toDecimal(d).toFixed(2);
}
