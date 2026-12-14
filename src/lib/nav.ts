/**
 * Navigation manifest for the executive shell. Icons are named here and mapped
 * to `react-icons/bs` components in Sidebar.tsx. Each item carries the
 * permission required to see it, so the sidebar filters per role.
 */

import type { Permission } from '@/lib/rbac';

export type NavIconName =
  | 'dashboard' | 'stock' | 'milling' | 'liquidity' | 'report' | 'closing'
  | 'supplier' | 'advance' | 'purchase' | 'approve' | 'product' | 'cleaning'
  | 'transfer' | 'count' | 'reconcile' | 'calculator' | 'customer' | 'po'
  | 'payment' | 'dispatch' | 'waybill' | 'export' | 'waste' | 'bank' | 'fx'
  | 'instruction' | 'imprest' | 'investment' | 'asset' | 'expense' | 'payable'
  | 'ticket' | 'users' | 'profile';

export interface NavItem {
  label: string;
  href: string;
  icon: NavIconName;
  permission?: Permission;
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
      { label: 'CFO Control Center', href: '/', icon: 'dashboard', permission: 'reports.view' },
      { label: 'Stock & Milling', href: '/dashboard/stock', icon: 'milling', permission: 'stock.read' },
      { label: 'Liquidity', href: '/dashboard/liquidity', icon: 'liquidity', permission: 'reports.view' },
      { label: 'Management Report', href: '/reports/management', icon: 'report', permission: 'reports.view' },
      { label: 'Closing Year Pack', href: '/reports/closing-year', icon: 'closing', permission: 'reports.view' },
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
  {
    id: 'factory', title: 'Milling & Warehouse', icon: 'cleaning',
    items: [
      { label: 'Products & Pricing', href: '/inventory/products', icon: 'product', permission: 'master.read' },
      { label: 'Daily Cleaning', href: '/inventory/daily-cleaning', icon: 'cleaning', permission: 'cleaning.read' },
      { label: 'Approve Cleaning', href: '/inventory/daily-cleaning/approve', icon: 'approve', permission: 'cleaning.approve', badge: 'pending' },
      { label: 'Grade Transfers', href: '/inventory/transfers', icon: 'transfer', permission: 'transfers.read' },
      { label: 'Stock Counts', href: '/inventory/stock-counts', icon: 'count', permission: 'reconciliation.read' },
      { label: 'Reconciliation', href: '/inventory/reconciliation', icon: 'reconcile', permission: 'reconciliation.read' },
      { label: 'Cost Calculator', href: '/tools/cost-calculator', icon: 'calculator', permission: 'reports.view' },
    ],
  },
  {
    id: 'sales', title: 'Sales & Export', icon: 'po',
    items: [
      { label: 'Customers', href: '/customers', icon: 'customer', permission: 'po.read' },
      { label: 'Purchase Orders', href: '/sales/purchase-orders', icon: 'po', permission: 'po.read' },
      { label: 'Approve PO', href: '/sales/approve-po', icon: 'approve', permission: 'po.approve', badge: 'pending' },
      { label: 'Customer Payments', href: '/sales/customer-payments', icon: 'payment', permission: 'payments.read' },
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
      { label: 'Investments', href: '/treasury/investments', icon: 'investment', permission: 'investments.read' },
      { label: 'Fixed Assets', href: '/treasury/fixed-assets', icon: 'asset', permission: 'assets.read' },
    ],
  },
  {
    id: 'finance', title: 'Finance & Governance', icon: 'expense',
    items: [
      { label: 'Expenses', href: '/finance/expenses', icon: 'expense', permission: 'expenses.read' },
      { label: 'Payables & Sukuk', href: '/finance/payables', icon: 'payable', permission: 'payables.read' },
      { label: 'Approval Tickets', href: '/governance/tickets', icon: 'ticket', permission: 'reports.view' },
      { label: 'Users & Audit', href: '/settings/users', icon: 'users', permission: 'reports.audit_view' },
    ],
  },
] as const;
