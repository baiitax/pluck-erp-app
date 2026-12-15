import type { ControlCenterData } from '@/lib/queries/control-center';

/** Do not display bank-dependent totals when the source lacks a usable snapshot. */
export function hasIncompleteBankEvidence(banks: ControlCenterData['banks'], reportingDate: string): boolean {
  return banks.length === 0 || banks.some(bank => !bank.weekEnding || bank.weekEnding > reportingDate);
}

/** Minimise account identifiers in the executive summary. */
export function maskAccountNumber(account: string): string {
  const value = account.trim();
  if (!value) return 'Not provided';
  return `•••• ${value.slice(-4)}`;
}
