/**
 * ============================================================================
 *  ACTION ERROR TEXT — what the operator is allowed to read
 *  ---------------------------------------------------------------------------
 *  Server Actions fail in two ways a form must tell apart:
 *
 *    • a control refusal raised on purpose — `FORBIDDEN: po.approve`,
 *      `SELF_APPROVAL_NOT_PERMITTED: …`, `PASSWORD_CHANGE_REQUIRED`,
 *      `Fiscal period … is CLOSED` — whose sentence is written FOR the person
 *      reading it and must be shown verbatim;
 *    • anything else (a driver error, a stack, a Next digest) which must NOT
 *      be echoed to the browser, only a generic sentence.
 *
 *  One function decides, so `DecisionForm` (void actions on the approval
 *  queues) and `ActionButton` (farm approval queues) cannot drift apart.
 * ============================================================================
 */

/**
 * The codes this application raises ON PURPOSE, as `CODE: sentence`.
 *
 * This is an ALLOWLIST, not a pattern: a loose `^[A-Z_]+: (.+)$` also matches a
 * PostgreSQL driver error such as `ERROR: relation "public.flock_batches" does
 * not exist`, and would have echoed a schema detail to the browser.
 *
 * Every entry below is raised somewhere in `src/` — keep it that way. (Verified
 * set: FORBIDDEN, HOUSE_CODE_TAKEN, ITEM_CODE_TAKEN, SITE_CODE_TAKEN,
 * WITHDRAWAL_LOCK, SELF_APPROVAL_NOT_PERMITTED, JUSTIFICATION_REQUIRED.)
 */
const KNOWN_CODES = new Set([
  'SELF_APPROVAL_NOT_PERMITTED',
  'JUSTIFICATION_REQUIRED',
  'WITHDRAWAL_LOCK',
  'HOUSE_CODE_TAKEN',
  'ITEM_CODE_TAKEN',
  'SITE_CODE_TAKEN',
  // Fiscal-period close register (services/fiscal-period.ts). The database
  // trigger raises these too, with the same `CODE: sentence` shape, so a
  // period refusal reads the same whether it came from the service or from
  // PostgreSQL.
  'FISCAL_PERIOD_LOCKED',
  'FISCAL_PERIOD_NOT_OPEN',
  'FISCAL_PERIOD_INVALID_TRANSITION',
  'FISCAL_PERIOD_NO_CHANGE',
  'FISCAL_PERIOD_NOT_FOUND',
  // Accounting module (services/accounting/*) — PostingError codes. Every one
  // is raised on purpose with a sentence written for the operator, so the
  // exception itself is the message.
  'UNBALANCED_JOURNAL', 'JOURNAL_NEEDS_LINES', 'JOURNAL_NEEDS_MEMO', 'JOURNAL_LINE_TWO_SIDED',
  'JOURNAL_NOT_FOUND', 'JOURNAL_NOT_PENDING', 'JOURNAL_ALREADY_REVERSED',
  'CONTROL_ACCOUNT_REQUIRES_OVERRIDE', 'OVERRIDE_REASON_REQUIRED',
  'BILL_NEEDS_LINES', 'BILL_NOT_FOUND', 'BILL_NOT_PENDING', 'BILL_NOT_OPEN', 'BILL_OVERPAYMENT',
  'BILL_SUPPLIER_MISMATCH', 'BILL_NEGATIVE_PAYABLE', 'BILL_EMPTY',
  //  The pre-spend budget guard (0028) refuses an approval that would breach a
  //  STRICT_HARD_CAP budget line, or a soft block with no CFO override — the
  //  guard's own sentence is what the approver needs to read.
  'BUDGET_GUARD_BLOCKED',
  'PAYMENT_EMPTY', 'PAYMENT_NEEDS_ALLOCATION',
  'CREDIT_AMOUNT', 'CREDIT_EXCEEDS_BILL', 'CREDIT_EXCEEDS_INVOICE', 'REASON_REQUIRED',
  'INVOICE_NEEDS_LINES', 'INVOICE_NOT_FOUND', 'INVOICE_NOT_PENDING', 'INVOICE_NOT_OPEN',
  'INVOICE_OVERPAYMENT', 'INVOICE_NEGATIVE_RECEIVABLE', 'INVOICE_EMPTY', 'RECEIPT_AMOUNT',
  'FEED_LINE_NOT_FOUND', 'FEED_LINE_ALREADY_PROCESSED', 'FEED_LINE_NOT_CATEGORIZED',
  'BANK_NOT_FOUND', 'BANK_ACCOUNT_MISMATCH', 'BANK_TX_NOT_FOUND', 'BANK_TX_RECONCILED',
  'BANK_TX_ALREADY_MATCHED',
  'CATEGORIZE_NEEDS_LEGS', 'CATEGORIZE_SPLIT_MISMATCH', 'CATEGORIZE_EMPTY',
  'REVERSAL_EMPTY', 'TEMPLATE_NEEDS_LINES',
  // Bank-statement & reconciliation workflows (services/accounting/
  // bank-statement-workflows.ts, statement-import.ts, posting-engine.ts) —
  // every one is a PostingError with a sentence written for the operator.
  'ALLOCATION_NOT_POSITIVE', 'ALLOCATION_MISMATCH',
  'BANK_FEE_EXCEEDS_LINE', 'BANK_FEE_ON_INFLOW', 'BANK_FEE_TAX_EXCEEDS_FEE',
  'BANK_NO_ACCOUNT_NUMBER', 'SAME_BANK_ACCOUNT', 'DESTINATION_BANK_REQUIRED',
  'ENTITY_TYPE_NOT_FOR_INFLOW', 'ENTITY_TYPE_NOT_FOR_OUTFLOW',
  'FEED_LINE_EXCLUDED', 'FEED_LINE_OPEN', 'PAIRED_LINE_ALREADY_RESOLVED',
  'FX_AMOUNT_INVALID', 'FX_RATE_INVALID', 'FX_RATE_REQUIRED',
  'GL_ACCOUNT_MISSING', 'JOURNAL_EMPTY', 'TAX_CODE_MISSING', 'TAX_EXCEEDS_ALLOCATION',
  'IMPORT_NO_ROWS', 'IMPREST_NOT_FOUND', 'IMPREST_REQUIRED',
  'PAYABLE_NOT_FOUND', 'PAYABLE_OVERPAYMENT', 'PO_NOT_FOUND',
  // Codes raised as plain Error in src/actions/accounting.ts.
  'ACCOUNT_CODE_EXISTS', 'BUDGET_NOT_FOUND', 'BUDGET_NOT_DRAFT', 'DUAL_CONTROL',
  // HR & payroll (services/hr/*). Every code below is raised on purpose with a
  // sentence written for the HR officer or approver reading it.
  'STATUTORY_CONFIG_MISSING', 'PAYROLL_NO_EMPLOYEES', 'PAYROLL_MONTH_INVALID', 'PAYROLL_PERIOD_INVALID',
  'PAYROLL_RUN_DUPLICATE', 'PAYROLL_UNBALANCED', 'PAYROLL_EMPTY', 'HR_BUCKET_UNKNOWN',
  'PAYROLL_RUN_NOT_FOUND', 'PAYROLL_RUN_NOT_IN_STATE',
  'LEAVE_NOT_FOUND', 'LEAVE_NOT_PENDING', 'LEAVE_DATES_INVALID',
  'PIECE_RATE_EMPTY', 'PIECE_RATE_DUPLICATE_WORKER', 'PIECE_RATE_UNITS_INVALID', 'PIECE_RATE_RATE_INVALID',
  'PIECE_RATE_NOT_FOUND',
  'LOAN_NOT_FOUND', 'LOAN_NOT_IN_STATE', 'LOAN_PRINCIPAL_INVALID', 'LOAN_TENOR_INVALID', 'LOAN_OVERPAYMENT',
  'LOAN_REPAYMENT_AMOUNT_INVALID', 'LOAN_FINANCE_SIGNATURE_REQUIRED',
  'OFFBOARDING_NOT_FOUND', 'OFFBOARDING_NOT_IN_STATE', 'OFFBOARDING_EXISTS', 'OFFBOARDING_FINANCE_SIGNATURE_REQUIRED',
  'EMPLOYEE_NOT_FOUND', 'EMPLOYEE_NAME_REQUIRED', 'EMPLOYEE_ALREADY_EXITED',
  'REQUISITION_NOT_FOUND', 'REQUISITION_NOT_IN_STATE', 'REQUISITION_ACTION_UNKNOWN',
  'REMITTANCE_NOT_FOUND', 'DOCUMENT_NOT_PENDING',
  'DISCIPLINARY_NOT_FOUND', 'DISCIPLINARY_STATUS_INVALID',
  'MISSING_PAYSLIPID', 'MISSING_RUNID', 'MISSING_EMPLOYEEID', 'MISSING_LEAVEID', 'MISSING_LOANID',
  'STATUTORY_RATE_INVALID', 'STATUTORY_BANDS_INVALID', 'STATUTORY_WINDOW_INVALID',
  'STATUTORY_CONFIG_NO_CHANGE', 'STATUTORY_CONFIG_LAST_ACTIVE',
  'CANDIDATE_STAGE_INVALID', 'CANDIDATE_NOT_FOUND', 'CANDIDATE_ALREADY_HIRED',
]);

/** Next prefixes server-action failures with a `Digest:` line in production. */
function stripDigest(message: string): string {
  return message
    .split('\n')
    .filter((line) => !/^Digest:/i.test(line))
    .join(' ')
    .trim();
}

/**
 * Turn whatever a Server Action threw into a sentence the operator can act on.
 * Never returns a raw driver/stack message.
 */
export function describeActionError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const message = stripDigest(raw);

  if (/^NEXT_REDIRECT/.test(message)) return 'Redirected — reload the page.';
  if (/^UNAUTHENTICATED$/.test(message)) return 'Your session has expired — sign in again.';
  if (/^PASSWORD_CHANGE_REQUIRED$/.test(message)) {
    return 'Your password must be changed before you can do this.';
  }
  if (/^FORBIDDEN/.test(message)) return 'You do not have permission to do this.';

  // The house convention: a refusal written for the operator carries a
  // `CODE: sentence` prefix (see lib/dual-control.ts). Only a code this
  // application actually raises is unwrapped — anything else (a driver's
  // `ERROR: …`) must not reach the browser.
  const coded = /^([A-Z][A-Z_]{3,}): (.+)$/.exec(message);
  if (coded && KNOWN_CODES.has(coded[1]!)) return coded[2]!.slice(0, 240);

  if (/^(SELF_APPROVAL_NOT_PERMITTED|JUSTIFICATION_REQUIRED|WITHDRAWAL_LOCK)/.test(message)) {
    return message.slice(0, 240);
  }
  if (KNOWN_CODES.has(coded?.[1] ?? '')) return coded![2]!.slice(0, 240);

  // A constraint/trigger message that names the rule (a closed fiscal period,
  // a stock shortfall) is still actionable; a connection/driver error is not.
  // The raw PostgreSQL trigger text is `ERROR: FISCAL_PERIOD_LOCKED: …`, which
  // the coded branch above will not have matched — unwrap it here.
  const pgCoded = /^(?:\w+:\s*)?(FISCAL_PERIOD_[A-Z_]+): (.+)$/.exec(message.replace(/^ERROR:\s*/i, ''));
  if (pgCoded && KNOWN_CODES.has(pgCoded[1]!)) return pgCoded[2]!.slice(0, 240);
  if (/(fiscal period|FISCAL_PERIOD_|is CLOSED|cannot sell|only \d+|shortfall|egg room has)/i.test(message)) {
    return message.slice(0, 240);
  }

  return 'The action failed. Nothing was saved.';
}
