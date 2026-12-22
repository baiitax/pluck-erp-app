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
  // HR & payroll lifecycle (0026).
  COMPUTED: 'cfo-pill-blue', HR_APPROVED: 'cfo-pill-blue', FINANCE_APPROVED: 'cfo-pill-blue',
  DISBURSED: 'cfo-pill-blue', REPAYING: 'cfo-pill-blue', HOD_REVIEW: 'cfo-pill-orange', HR_REVIEW: 'cfo-pill-orange',
  PROBATION: 'cfo-pill-orange', SUSPENDED: 'cfo-pill-orange', ON_LEAVE: 'cfo-pill-blue',
  TERMINATED: 'cfo-pill-red', RESIGNED: 'cfo-pill-slate', RETIRED: 'cfo-pill-slate',
  INVESTIGATING: 'cfo-pill-blue', HEARING: 'cfo-pill-orange', DECIDED: 'cfo-pill-blue', APPEALED: 'cfo-pill-orange',
  INITIATED: 'cfo-pill-slate', CLEARANCE: 'cfo-pill-orange', FINAL_SETTLEMENT: 'cfo-pill-orange',
  SCREENING: 'cfo-pill-blue', INTERVIEW: 'cfo-pill-blue', OFFER: 'cfo-pill-blue', HIRED: 'cfo-pill-green', WITHDRAWN: 'cfo-pill-slate',
  APPROVED_HR: 'cfo-pill-blue', FILLED: 'cfo-pill-green', HR_REJECTED: 'cfo-pill-red',
  // FP&A target-plan & budget lifecycle (0028).
  ACTIVE_APPROVED: 'cfo-pill-green', SUPERSEDED: 'cfo-pill-slate', ARCHIVED: 'cfo-pill-slate',
  IN_REVIEW: 'cfo-pill-orange', LOCKED_CLOSED: 'cfo-pill-red',
};

const LABELS: Record<string, string> = {
  GR_I: 'GR-I', GR_II: 'GR-II', GR_II_SPECIAL: 'GR-II Special', PP: 'PP',
  ADMIN_OVERHEAD: 'Admin Overhead',
  DIRECTOR_DRAW: 'Director Draw', OTHER_REVENUE_OFFSET: 'Revenue Offset', STOCK_WRITE_OFF: 'Stock Write-off', DEPRECIATION: 'Depreciation',
  MAIN_SEASON: 'Main Season', OFF_SEASON: 'Off Season', FULL_YEAR: 'Full Year',
  GR_2_SPECIAL: 'GR-II Special', IN_TRANSIT: 'In Transit', PARTIALLY_PAID: 'Partially Paid',
  PARTIALLY_SETTLED: 'Partially Settled', PARTIALLY_DISPATCHED: 'Partially Dispatched',
  SOFT_CLOSED: 'Soft Closed', HARD_LOCKED: 'Hard Locked',
  HR_MANAGER: 'HR Manager',
  POULTRY_OPERATIONS: 'Poultry Operations', BIOLOGICAL_ASSET: 'Biological Asset', ADMINISTRATIVE: 'Administrative',
  SELLING_DISTRIBUTION: 'Selling & Distribution',
  FULL_TIME: 'Full Time', PART_TIME: 'Part Time', CASUAL_PIECE_RATE: 'Casual (Piece-Rate)', CONTRACT: 'Contract',
  INTERN: 'Intern', NATIONAL_SERVICE: 'National Service',
  COMPUTED: 'Computed', HR_APPROVED: 'HR Approved', FINANCE_APPROVED: 'Finance Approved',
  HR_REVIEW: 'HR Review', HOD_REVIEW: 'HOD Review', DISBURSED: 'Disbursed', REPAYING: 'Repaying',
  PRESENT: 'Present', ABSENT: 'Absent', LATE: 'Late', HALF_DAY: 'Half Day', LEAVE: 'Leave', HOLIDAY: 'Holiday', REST_DAY: 'Rest Day',
  BANK_TRANSFER: 'Bank Transfer', CASH: 'Cash', CHEQUE: 'Cheque', MOBILE_MONEY: 'Mobile Money',
  ACTIVE_APPROVED: 'Active Approved', SUPERSEDED: 'Superseded', IN_REVIEW: 'In Review', LOCKED_CLOSED: 'Locked',
  PENDING_APPROVAL: 'Pending Approval', BASELINE: 'Baseline', REFORECAST: 'Reforecast',
};

export default function Pill({ status }: { status: string }) {
  const cls = MAP[status] ?? 'cfo-pill-slate';
  return <span className={`cfo-pill ${cls}`}>{LABELS[status] ?? status.replaceAll('_', ' ')}</span>;
}
