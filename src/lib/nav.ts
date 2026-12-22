/**
 * Navigation manifest for the executive shell. Icons are named here and mapped
 * to `react-icons/bs` components in Sidebar.tsx. Each item carries the
 * permission required to see it, so the sidebar filters per role.
 */

import { can, type Permission, type Role } from '@/lib/rbac';
import { canRoleAccessPath } from '@/lib/route-access';

export type NavIconName =
  | 'dashboard' | 'stock' | 'milling' | 'liquidity' | 'report' | 'closing'
  | 'supplier' | 'advance' | 'purchase' | 'approve' | 'product' | 'cleaning'
  | 'transfer' | 'count' | 'reconcile' | 'calculator' | 'customer' | 'po'
  | 'payment' | 'dispatch' | 'waybill' | 'export' | 'waste' | 'bank' | 'fx'
  | 'instruction' | 'imprest' | 'investment' | 'asset' | 'expense' | 'payable'
  | 'ticket' | 'users' | 'profile' | 'documents'
  | 'farm' | 'flock' | 'penlog' | 'eggs' | 'feed' | 'health' | 'farmsale' | 'farmexpense'
  // Accounting module (0022)
  | 'gl' | 'journal' | 'bankfeed' | 'recon' | 'bill' | 'invoice' | 'tax' | 'budget' | 'wizard' | 'ledger'
  // HR portal (0026)
  | 'hr' | 'recruit' | 'employee' | 'attendance' | 'pieceRate' | 'leave' | 'loan' | 'payroll' | 'performance' | 'relations' | 'offboarding' | 'myHr';

export interface NavItem {
  label: string;
  href: string;
  icon: NavIconName;
  permission?: Permission;
  roles?: readonly Role[];
  badge?: 'pending' | 'new';
}

export interface NavSection {
  id: string;
  title: string;
  icon: NavIconName;
  items: NavItem[];
}

export const NAV_SECTIONS: readonly NavSection[] = [
  {
    id: 'control-center', title: 'Executive Analytics', icon: 'dashboard',
    items: [
      { label: 'Executive Dashboard', href: '/dashboard/executive', roles: ['DIRECTOR', 'CFO'], icon: 'dashboard', permission: 'reports.view' },
      // The executive target-setting workbench (0028) — one governing plan per
      // fiscal year, its five tabs of KPI targets and the budget-derived
      // coherence panel. DIRECTOR/CFO only.
      { label: 'Target Setting', href: '/dashboard/executive/targets', roles: ['DIRECTOR', 'CFO'], icon: 'report', permission: 'reports.view' },
      // The Director's CRUD console for the poultry division. It existed at this
      // route and was guarded (`requireFinanceOrRedirect`) but appeared in no nav
      // section, so the only way to reach it was to type the URL.
      { label: 'Farm Records', href: '/dashboard/executive/farm-records', roles: ['DIRECTOR', 'CFO'], icon: 'farm', permission: 'reports.view' },
      { label: 'CFO Control Center', href: '/', roles: ['DIRECTOR', 'CFO'], icon: 'dashboard', permission: 'reports.view' },
      { label: 'Stock & Milling', href: '/dashboard/stock', icon: 'milling', permission: 'stock.read' },
      { label: 'Liquidity', href: '/dashboard/liquidity', roles: ['DIRECTOR', 'CFO'], icon: 'liquidity', permission: 'reports.view' },
      { label: 'Management Report', href: '/reports/management', roles: ['DIRECTOR', 'CFO'], icon: 'report', permission: 'reports.view' },
      { label: 'Closing Year Pack', href: '/reports/closing-year', roles: ['DIRECTOR', 'CFO'], icon: 'closing', permission: 'reports.view' },
    ],
  },
  {
    id: 'procurement', title: 'Procurement & Suppliers', icon: 'supplier',
    items: [
      { label: 'Suppliers', href: '/suppliers', icon: 'supplier', permission: 'stock.read' },
      { label: 'Stock Purchases', href: '/procurement/stock-purchases', icon: 'purchase', permission: 'stock.read' },
      { label: 'Approve Stock', href: '/procurement/stock-purchases/approve', icon: 'approve', permission: 'stock.approve', badge: 'pending' },
      { label: 'Supplier Advances', href: '/procurement/supplier-advances', icon: 'advance', permission: 'advances.read' },
    ],
  },
  // ---------------------------------------------------------------------------
  //  POULTRY FARM — the eight farm operational pages, in the order a
  //  farm manager actually works a day: the hub first, then the flock, the pen
  //  log, the eggs, the store, the health book, the gate and the cash.
  //  This is the Farm Manager's entire workspace (see visibleNavigation).
  //
  //  Placed AFTER Procurement & Suppliers: the farm buys feed and vet drugs
  //  through the same supplier book as the export mill, so the procurement
  //  section the operator already knows comes first and the poultry division
  //  sits directly beneath it. (FARM_MANAGER never sees the intervening
  //  sections, so this position changes nothing for that role — its sidebar is
  //  still the farm block alone, see visibleNavigation.)
  // ---------------------------------------------------------------------------
  {
    id: 'farm', title: 'Poultry Farm', icon: 'farm',
    items: [
      { label: 'Farm Hub', href: '/farm', roles: ['DIRECTOR', 'CFO', 'FARM_MANAGER'], icon: 'farm', permission: 'farm.read' },
      { label: 'Flock Batches', href: '/farm/flocks', roles: ['DIRECTOR', 'CFO', 'FARM_MANAGER'], icon: 'flock', permission: 'farm.read' },
      { label: 'Daily Pen Logs', href: '/farm/daily-logs', roles: ['DIRECTOR', 'CFO', 'FARM_MANAGER'], icon: 'penlog', permission: 'farm.read' },
      { label: 'Egg Collections', href: '/farm/eggs', roles: ['DIRECTOR', 'CFO', 'FARM_MANAGER'], icon: 'eggs', permission: 'farm.read' },
      { label: 'Feed & Vet Store', href: '/farm/feed-vet', roles: ['DIRECTOR', 'CFO', 'FARM_MANAGER'], icon: 'feed', permission: 'farm.read' },
      { label: 'Health & Biosecurity', href: '/farm/health', roles: ['DIRECTOR', 'CFO', 'FARM_MANAGER'], icon: 'health', permission: 'farm.read' },
      { label: 'Farm Gate Sales', href: '/farm/sales', roles: ['DIRECTOR', 'CFO', 'FARM_MANAGER'], icon: 'farmsale', permission: 'farm.read' },
      { label: 'Farm Expenses', href: '/farm/expenses', roles: ['DIRECTOR', 'CFO', 'FARM_MANAGER'], icon: 'farmexpense', permission: 'farm.read' },
      { label: 'Daily Report', href: '/farm/daily-report', roles: ['DIRECTOR', 'CFO', 'FARM_MANAGER'], icon: 'report', permission: 'farm.read' },
    ],
  },
  {
    id: 'factory', title: 'Milling & Warehouse', icon: 'cleaning',
    items: [
      { label: 'Products & Pricing', href: '/inventory/products', icon: 'product', permission: 'master.read' },
      { label: 'Daily Cleaning', href: '/inventory/daily-cleaning', icon: 'cleaning', permission: 'cleaning.read' },
      { label: 'Approve Cleaning', href: '/inventory/daily-cleaning/approve', icon: 'approve', permission: 'cleaning.approve', badge: 'pending' },
      { label: 'Grade Transfers', href: '/inventory/transfers', icon: 'transfer', permission: 'transfers.read' },
      { label: 'Stock Counts', href: '/inventory/stock-counts', icon: 'count', permission: 'reconciliation.read' },
      { label: 'Stock Reconciliation', href: '/inventory/reconciliation', icon: 'reconcile', permission: 'reconciliation.read' },
      { label: 'Opening Stock', href: '/inventory/opening-stock', roles: ['DIRECTOR', 'CFO'], icon: 'count', permission: 'reconciliation.read' },
      { label: 'Cost Calculator', href: '/tools/cost-calculator', icon: 'calculator', permission: 'reports.view' },
    ],
  },
  {
    id: 'sales', title: 'Sales & Export', icon: 'po',
    items: [
      { label: 'Customers', href: '/customers', icon: 'customer', permission: 'po.read' },
      { label: 'Purchase Orders', href: '/sales/purchase-orders', icon: 'po', permission: 'po.read' },
      { label: 'Approve PO', href: '/sales/approve-po', icon: 'approve', permission: 'po.approve', badge: 'pending' },
      { label: 'Customer Payments', href: '/sales/customer-payments', roles: ['DIRECTOR', 'CFO'], icon: 'payment', permission: 'payments.read' },
      { label: 'Dispatches', href: '/logistics/dispatches', icon: 'dispatch', permission: 'dispatches.read' },
      { label: 'Export Ledger', href: '/logistics/export-ledger', icon: 'export', permission: 'dispatches.read' },
      { label: 'Waste Sales', href: '/sales/waste-sales', icon: 'waste', permission: 'waste.read' },
    ],
  },
  {
    id: 'treasury', title: 'Treasury & Capital', icon: 'bank',
    items: [
      { label: 'Bank Accounts', href: '/treasury/banks', icon: 'bank', permission: 'banks.read' },
      { label: 'FX Rates', href: '/treasury/fx-rates', icon: 'fx', permission: 'fx.read' },
      { label: 'Bank Instructions', href: '/treasury/bank-instructions', icon: 'instruction', permission: 'instructions.read' },
      { label: 'Imprest / Petty Cash', href: '/treasury/imprest', icon: 'imprest', permission: 'imprest.read' },
      { label: 'Investments', href: '/treasury/investments', roles: ['DIRECTOR', 'CFO'], icon: 'investment', permission: 'investments.read' },
      { label: 'Fixed Assets', href: '/treasury/fixed-assets', icon: 'asset', permission: 'assets.read' },
    ],
  },
  {
    id: 'accounting', title: 'Accounting & GL', icon: 'gl',
    items: [
      { label: 'Books Health', href: '/accounting', roles: ['DIRECTOR', 'CFO', 'ACCOUNTANT'], icon: 'gl', permission: 'accounting.read' },
      { label: 'Chart of Accounts', href: '/accounting/chart-of-accounts', roles: ['DIRECTOR', 'CFO', 'ACCOUNTANT'], icon: 'ledger', permission: 'accounting.read' },
      { label: 'Journals', href: '/accounting/journals', roles: ['DIRECTOR', 'CFO', 'ACCOUNTANT'], icon: 'journal', permission: 'accounting.read' },
      { label: 'Bank Feeds', href: '/accounting/bank-feeds', roles: ['DIRECTOR', 'CFO', 'ACCOUNTANT'], icon: 'bankfeed', permission: 'accounting.read', badge: 'pending' },
      { label: 'Reconciliation', href: '/accounting/reconciliation', roles: ['DIRECTOR', 'CFO', 'ACCOUNTANT'], icon: 'recon', permission: 'accounting.read' },
      { label: 'Payables & Bills', href: '/accounting/payables', roles: ['DIRECTOR', 'CFO', 'ACCOUNTANT'], icon: 'bill', permission: 'accounting.read' },
      { label: 'Receivables & Invoices', href: '/accounting/receivables', roles: ['DIRECTOR', 'CFO', 'ACCOUNTANT'], icon: 'invoice', permission: 'accounting.read' },
      { label: 'VAT & WHT', href: '/accounting/taxes', roles: ['DIRECTOR', 'CFO', 'ACCOUNTANT'], icon: 'tax', permission: 'accounting.read' },
      { label: 'Budgets', href: '/accounting/budgets', roles: ['DIRECTOR', 'CFO', 'ACCOUNTANT'], icon: 'budget', permission: 'accounting.read' },
      { label: 'Financial Statements', href: '/accounting/reports', roles: ['DIRECTOR', 'CFO', 'ACCOUNTANT'], icon: 'report', permission: 'accounting.read' },
      { label: 'Period Close', href: '/accounting/period-close', roles: ['DIRECTOR', 'CFO', 'ACCOUNTANT'], icon: 'wizard', permission: 'accounting.read' },
    ],
  },
  // ---------------------------------------------------------------------------
  //  HR & PAYROLL — the people desk (migration 0026). Added AFTER the accounting
  //  suite: DIRECTOR/CFO reach HR from the bottom of their rail without the
  //  page order changing for any other role. The HR_MANAGER's whole workspace
  //  is this section plus `/my-hr` (see visibleNavigation).
  // ---------------------------------------------------------------------------
  {
    id: 'hr', title: 'HR & Payroll', icon: 'hr',
    items: [
      { label: 'HR Dashboard', href: '/hr', icon: 'hr', permission: 'hr.read' },
      { label: 'Recruitment', href: '/hr/recruitment', icon: 'recruit', permission: 'hr.read' },
      { label: 'Employees', href: '/hr/employees', icon: 'employee', permission: 'hr.read' },
      { label: 'Attendance', href: '/hr/attendance', icon: 'attendance', permission: 'hr.read' },
      { label: 'Piece-Rate Sheets', href: '/hr/piece-rate', icon: 'pieceRate', permission: 'hr.read', badge: 'pending' },
      // The one HR page the HOD may open (hr.leave.review) — no salary on it.
      { label: 'Leave & Relief', href: '/hr/leave', icon: 'leave', permission: 'hr.read', roles: ['DIRECTOR', 'CFO', 'HR_MANAGER'] },
      { label: 'Leave Approvals', href: '/hr/leave', icon: 'leave', permission: 'hr.leave.review', roles: ['HOD'] },
      { label: 'Loans & Advances', href: '/hr/loans-advances', icon: 'loan', permission: 'hr.read' },
      { label: 'Payroll', href: '/hr/payroll', icon: 'payroll', permission: 'hr.read', badge: 'pending' },
      { label: 'Performance', href: '/hr/performance', icon: 'performance', permission: 'hr.read' },
      { label: 'Employee Relations', href: '/hr/relations', icon: 'relations', permission: 'hr.read' },
      { label: 'Offboarding', href: '/hr/offboarding', icon: 'offboarding', permission: 'hr.read' },
      { label: 'My HR Record', href: '/my-hr', icon: 'myHr', permission: 'hr.read' },
    ],
  },
  {
    id: 'documents', title: 'Documents', icon: 'documents',
    items: [
      // `/documents` renders only the documents the role can open, so the hub
      // itself is gated on the broadest document permission (stock.read), not
      // on po.read — otherwise a stock/cleaning role could not reach its own
      // documents at all.
      { label: 'Shareable Documents', href: '/documents', icon: 'documents', permission: 'stock.read' },
      { label: 'Invoices & Terms', href: '/documents#purchase-orders', icon: 'waybill', permission: 'po.read' },
      { label: 'Waybills & Permits', href: '/documents#logistics', icon: 'dispatch', permission: 'dispatches.read' },
      { label: 'Production Logs', href: '/documents#production', icon: 'cleaning', permission: 'cleaning.read' },
      { label: 'Ledgers & Reports', href: '/documents#ledgers-reports', icon: 'report', permission: 'payables.read' },
    ],
  },
  {
    id: 'finance', title: 'Finance & Governance', icon: 'expense',
    items: [
      { label: 'Farm House Finance', href: '/finance/farm-house', roles: ['DIRECTOR', 'CFO'], icon: 'farm', permission: 'farm.finance.view', badge: 'pending' },
      { label: 'Fiscal Periods', href: '/finance/periods', roles: ['DIRECTOR', 'CFO'], icon: 'closing', permission: 'reports.view' },
      { label: 'Expenses', href: '/finance/expenses', icon: 'expense', permission: 'expenses.read' },
      { label: 'Payables & Sukuk', href: '/finance/payables', icon: 'payable', permission: 'payables.read' },
      { label: 'Approval Tickets', href: '/governance/tickets', icon: 'ticket', permission: 'tickets.create' },
      { label: 'Users & Audit', href: '/settings/users', roles: ['DIRECTOR', 'CFO'], icon: 'users', permission: 'reports.audit_view' },
      { label: 'Database & Exports', href: '/settings/database', roles: ['DIRECTOR'], icon: 'export' },
    ],
  },
] as const;

/**
 * Navigation mirrors both the page permission guard and its role guard.
 *
 * The third filter is the one that keeps the manifest honest: an item is only
 * drawn if the route policy would actually let the role open it. Without it a
 * permission the role happens to hold (a FARM_MANAGER holds `expenses.read`)
 * would put an export-side page in the sidebar that the proxy then bounces.
 *
 * The Farm Manager's workspace is the farm section and nothing else — the
 * eight operational pages. Everything else belongs to the export business.
 */
export function visibleNavigation(role: Role): NavSection[] {
  return NAV_SECTIONS
    .filter((section) => role !== 'FARM_MANAGER' || section.id === 'farm')
    // The Accountant is an accounting-only role: its sidebar is the Accounting
    // & GL section and nothing else.
    .filter((section) => role !== 'ACCOUNTANT' || section.id === 'accounting')
    // The HR Manager's workspace is the HR & Payroll section and nothing else.
    .filter((section) => role !== 'HR_MANAGER' || section.id === 'hr')
    .map((section) => ({
      ...section,
      items: section.items.filter(
        (item) =>
          (!item.permission || can(role, item.permission)) &&
          (!item.roles || item.roles.includes(role)) &&
          canRoleAccessPath(role, item.href.split('#')[0]!),
      ),
    }))
    .filter((section) => section.items.length > 0);
}
