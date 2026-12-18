const MAP: Record<string, string> = {
  APPROVED: 'cfo-pill-green', PAID: 'cfo-pill-green', COMPLETED: 'cfo-pill-green', DELIVERED: 'cfo-pill-green',
  PROCESSED: 'cfo-pill-green', SETTLED: 'cfo-pill-green', VERIFIED: 'cfo-pill-blue', SENT: 'cfo-pill-blue',
  ACTIVE: 'cfo-pill-green', FULFILLED: 'cfo-pill-green', POSTED: 'cfo-pill-green', CLOSED: 'cfo-pill-green', SHIPPED: 'cfo-pill-blue',
  PENDING: 'cfo-pill-orange', PARTIALLY_PAID: 'cfo-pill-orange', PARTIALLY_SETTLED: 'cfo-pill-orange',
  PARTIALLY_DISPATCHED: 'cfo-pill-orange', SUBMITTED: 'cfo-pill-orange', OPEN: 'cfo-pill-blue', UNPAID: 'cfo-pill-orange',
  UNFULFILLED: 'cfo-pill-slate', DRAFT: 'cfo-pill-slate', COUNTED: 'cfo-pill-slate', OUTSTANDING: 'cfo-pill-orange',
  REJECTED: 'cfo-pill-red', CANCELLED: 'cfo-pill-red', IMPAIRED: 'cfo-pill-red', OVERDUE: 'cfo-pill-red',
  IN_TRANSIT: 'cfo-pill-blue', OFFLOADED: 'cfo-pill-blue', LIQUIDATED: 'cfo-pill-slate', DISPOSED: 'cfo-pill-slate',
  OUTSTANDING_: 'cfo-pill-orange', FULLY_DEPRECIATED: 'cfo-pill-slate', WRITTEN_OFF: 'cfo-pill-red',
  // Fiscal-period lifecycle (FiscalPeriodStatus).
  SOFT_CLOSED: 'cfo-pill-orange', HARD_LOCKED: 'cfo-pill-red',
};

const LABELS: Record<string, string> = {
  GR_I: 'GR-I', GR_II: 'GR-II', GR_II_SPECIAL: 'GR-II Special', PP: 'PP',
  DIRECT_FACTORY: 'Direct Factory', EXPORT_LOGISTICS: 'Export Logistics', ADMIN_OVERHEAD: 'Admin Overhead',
  DIRECTOR_DRAW: 'Director Draw', OTHER_REVENUE_OFFSET: 'Revenue Offset', STOCK_WRITE_OFF: 'Stock Write-off', DEPRECIATION: 'Depreciation',
  MAIN_SEASON: 'Main Season', OFF_SEASON: 'Off Season', FULL_YEAR: 'Full Year',
  GR_2_SPECIAL: 'GR-II Special', IN_TRANSIT: 'In Transit', PARTIALLY_PAID: 'Partially Paid',
  PARTIALLY_SETTLED: 'Partially Settled', PARTIALLY_DISPATCHED: 'Partially Dispatched',
  SOFT_CLOSED: 'Soft Closed', HARD_LOCKED: 'Hard Locked',
};

export default function Pill({ status }: { status: string }) {
  const cls = MAP[status] ?? 'cfo-pill-slate';
  return <span className={`cfo-pill ${cls}`}>{LABELS[status] ?? status.replaceAll('_', ' ')}</span>;
}
