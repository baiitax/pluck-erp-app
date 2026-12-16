/**
 * ============================================================================
 *  ACCOUNTING EXCEPTIONS
 *  ---------------------------------------------------------------------------
 *  A deficit is never clamped away. When the physical ledger shows negative
 *  stock on hand (received more than exists, dispatched more than was clean,
 *  sold more waste than was generated) the engine raises an
 *  `AccountingException` carrying the exact figures so the UI can render an
 *  explicit control alert instead of a false zero.
 * ============================================================================
 */

export type ExceptionSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type ExceptionCode =
  | 'NEGATIVE_STOCK'
  | 'NEGATIVE_WASTE'
  | 'MASS_BALANCE_GAP'
  | 'UNSEEN_LOSS_ANOMALY'
  | 'RECONCILIATION_PENDING'
  | 'RECONCILIATION_VARIANCE'
  | 'FX_RATE_MISSING'
  | 'FX_STALE'
  | 'OVER_PAYMENT'
  | 'PAYABLE_OVERPAYMENT'
  | 'VALUATION_INCOMPLETE'
  | 'DISPATCH_EXCEEDS_CLEAN'
  | 'DISPATCH_REVENUE_MISMATCH'
  | 'DISPATCH_PO_UNLINKED'
  | 'YIELD_IMPLAUSIBLE'
  | 'OPENING_NEGATIVE'
  | 'BOOKS_RESET'
  | 'STALE_CLOSING_FX'
  | 'BANK_BALANCE_MISSING'
  | 'DATA_UNAVAILABLE';

export interface ExceptionDetail {
  code: ExceptionCode;
  severity: ExceptionSeverity;
  message: string;
  /** Domain entity the exception refers to (product, PO, supplier...). */
  entity?: string;
  entityId?: string;
  /** Signed quantity in canonical KG, when relevant. Decimal string. */
  qtyKg?: string;
  /** Amount in NGN, when relevant. Decimal string. */
  amountNgn?: string;
}

export class AccountingException extends Error {
  readonly details: ExceptionDetail[];

  constructor(details: ExceptionDetail[] | ExceptionDetail) {
    const list = Array.isArray(details) ? details : [details];
    const first = list[0];
    super(
      first
        ? `[accounting] ${first.code}: ${first.message}`
        : '[accounting] exception raised',
    );
    this.name = 'AccountingException';
    this.details = list;
  }

  /** Highest severity present in the exception payload. */
  get severity(): ExceptionSeverity {
    const order: ExceptionSeverity[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
    return this.details.reduce<ExceptionSeverity>(
      (worst, d) => (order.indexOf(d.severity) > order.indexOf(worst) ? d.severity : worst),
      'LOW',
    );
  }
}

/**
 * Raised when a required dataset is absent (no FX rows, no approved purchases,
 * no reporting period data). Distinct from a logic exception: the UI treats it
 * as "DATA UNAVAILABLE" rather than as a control deficit. Still an
 * `AccountingException` so existing catch sites keep working.
 */
export class DataUnavailableException extends AccountingException {
  constructor(message: string, entity = 'DATASET', entityId?: string) {
    super({
      code: 'DATA_UNAVAILABLE',
      severity: 'HIGH',
      message,
      entity,
      ...(entityId ? { entityId } : {}),
    });
    this.name = 'DataUnavailableException';
  }
}
