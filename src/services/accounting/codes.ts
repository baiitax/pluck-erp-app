/**
 * ============================================================================
 *  CHART OF ACCOUNTS — code-level helpers
 *  ---------------------------------------------------------------------------
 *  Pure functions over the seeded IFRS chart (migration 0022). Kept free of
 *  Prisma so they can be unit-tested and reused by statements, tax and PDFs.
 * ============================================================================
 */

export type AccountType = 'ASSET' | 'CONTRA_ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';

export const ACCOUNT_TYPE_LABEL: Record<string, string> = {
  ASSET: 'Asset',
  CONTRA_ASSET: 'Contra-Asset',
  LIABILITY: 'Liability',
  EQUITY: 'Equity',
  REVENUE: 'Revenue',
  EXPENSE: 'Expense',
};

/** First digit of the account code → the IFRS statement class. */
export function statementClassOf(code: string, accountType?: string): 'BALANCE_SHEET' | 'P_AND_L' {
  if (accountType === 'REVENUE' || accountType === 'EXPENSE') return 'P_AND_L';
  const first = code.trim().charAt(0);
  if (first === '4' || first === '5' || first === '6' || first === '7') return 'P_AND_L';
  return 'BALANCE_SHEET';
}

/** Presentation group inside the balance sheet / P&L. */
export function presentationGroup(code: string, accountType?: string): string {
  if (accountType === 'CONTRA_ASSET') return 'Less: Accumulated Depreciation';
  if (accountType === 'ASSET') {
    if (code.startsWith('10') || code.startsWith('11')) return 'Cash & Cash Equivalents';
    if (code.startsWith('12') || code.startsWith('13')) return 'Trade & Other Receivables';
    if (code.startsWith('14')) return 'Inventories';
    if (code.startsWith('15')) return 'Biological Assets';
    if (code.startsWith('16')) return 'Property, Plant & Equipment';
    if (code.startsWith('17')) return 'Long-Term Investments';
    return 'Other Assets';
  }
  if (accountType === 'LIABILITY') {
    if (code.startsWith('21')) return 'Trade & Other Payables';
    if (code.startsWith('22')) return 'Borrowings & Sukuk';
    if (code.startsWith('23')) return 'Statutory & Tax Payables';
    if (code.startsWith('24')) return 'Accruals';
    return 'Other Liabilities';
  }
  if (accountType === 'EQUITY') return 'Shareholders’ Equity';
  if (accountType === 'REVENUE') return code === '4190' ? 'Other Income' : 'Revenue';
  if (accountType === 'EXPENSE') {
    if (code === '7110') return 'Other Expenses';
    if (code.startsWith('51')) return 'Cost of Sales';
    if (code.startsWith('61')) return 'Operating Expenses';
    if (code.startsWith('62')) return 'Administrative Expenses';
    return 'Operating Expenses';
  }
  return 'Other';
}

/** Cash-flow section from the code (mirrors the seeded `cash_flow_section`). */
export function cashFlowSectionOf(code: string): 'OPERATING' | 'INVESTING' | 'FINANCING' {
  if (code.startsWith('16') || code.startsWith('17') || code.startsWith('169')) return 'INVESTING';
  if (code.startsWith('22') || code.startsWith('31')) return 'FINANCING';
  return 'OPERATING';
}

/** True when the code is one of the seeded cash & bank accounts. */
export function isCashAccount(code: string): boolean {
  return code === '1010' || code === '1130' || code === '1110';
}

/** Format an account code + name for display in a dropdown or register. */
export function accountLabel(code: string, name: string): string {
  return `${code} · ${name}`;
}

/** Validate a code the operator typed into the new-account drawer. */
export function validateNewAccountCode(code: string): string | null {
  const trimmed = code.trim();
  if (!/^[0-9]{4}$/.test(trimmed)) return 'Account code must be exactly 4 digits (e.g. 5320).';
  return null;
}
