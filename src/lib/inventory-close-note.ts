/**
 * Why the inventory line can legitimately read ₦0.00.
 *
 * The season closes with a physical count: posted reconciliations dated the
 * reporting date drive RAW, CLEAN and every waste grade to zero, and the new
 * season reopens with its own opening entry the next day. A zero on the balance
 * sheet is therefore correct — but it looks like a broken query, so the screen
 * has to say which count did it.
 *
 * Pure: no database, no dates parsed from strings beyond formatting.
 */
export interface InventoryCloseEvidence {
  /** Total inventory value as a decimal string, e.g. "0.00". */
  totalNgn: string;
  /** POSTED stock reconciliations dated exactly the reporting date. */
  countOnReportingDate: number;
  /** Net adjustment quantity posted by those counts, signed, in kg. */
  netKgOnReportingDate: string;
  /** Reporting date already formatted for display, e.g. "31 Oct 2026". */
  reportingDateLabel: string;
}

export function inventoryClosingNote(evidence: InventoryCloseEvidence): string | null {
  const { totalNgn, countOnReportingDate, netKgOnReportingDate, reportingDateLabel } = evidence;
  if (Number(totalNgn) !== 0) return null;
  if (!Number.isFinite(countOnReportingDate) || countOnReportingDate <= 0) return null;

  const kg = Number(netKgOnReportingDate);
  const net = Number.isFinite(kg)
    ? `${kg < 0 ? '−' : ''}${Math.abs(kg).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 3 })} kg`
    : null;

  const counts = `${countOnReportingDate} posted stock count${countOnReportingDate === 1 ? '' : 's'}`;
  return net
    ? `Closed to zero by ${counts} on ${reportingDateLabel} (net ${net}).`
    : `Closed to zero by ${counts} on ${reportingDateLabel}.`;
}
