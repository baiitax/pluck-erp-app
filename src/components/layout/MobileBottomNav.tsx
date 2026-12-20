'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LuBird, LuCalendarCheck, LuClipboardCheck, LuEgg, LuFactory, LuLayoutDashboard, LuMenu, LuNotebookPen, LuPackagePlus, LuPlus, LuReceipt, LuUsers, LuWallet } from 'react-icons/lu';
import { NAV_SECTIONS } from '@/lib/nav';
import MobileQuickActionSheet, { type MobileSheetLink } from './MobileQuickActionSheet';

type Sheet = 'quick' | 'approvals' | 'menu' | null;
const opsQuick: MobileSheetLink[] = [
  { label: 'Log daily cleaning run', href: '/inventory/daily-cleaning' },
  { label: 'Receive raw stock delivery', href: '/procurement/stock-purchases' },
  { label: 'Create gate dispatch / waybill', href: '/logistics/dispatches' },
  { label: 'Record stock count', href: '/inventory/stock-counts' },
  { label: 'By-product sales (read-only)', href: '/sales/waste-sales' },
  { label: 'Submit internal ticket', href: '/governance/tickets' },
];
const hodQuick: MobileSheetLink[] = [
  { label: 'Factory expenses', href: '/finance/expenses' },
  { label: 'Log daily cleaning run', href: '/inventory/daily-cleaning' },
  { label: 'Inter-grade clean transfer', href: '/inventory/transfers' },
  { label: 'Record supplier advance', href: '/procurement/supplier-advances' },
  { label: 'Container cost calculator', href: '/tools/cost-calculator' },
  { label: 'Create gate dispatch / waybill', href: '/logistics/dispatches' },
];
const triage: MobileSheetLink[] = [
  { label: 'Raw stock purchases', href: '/procurement/stock-purchases/approve' },
  { label: 'Cleaning logs', href: '/inventory/daily-cleaning/approve' },
  { label: 'Submitted warehouse counts', href: '/inventory/stock-counts' },
  { label: 'Factory expenses', href: '/finance/expenses' },
  { label: 'Internal tickets', href: '/governance/tickets' },
];
const farmQuick: MobileSheetLink[] = [
  { label: 'Log daily pen round', href: '/farm/daily-logs' },
  { label: 'Record egg collection', href: '/farm/eggs' },
  { label: 'Book feed / vet issue', href: '/farm/feed-vet' },
  { label: 'Record farm-gate sale', href: '/farm/sales' },
  { label: 'Submit a farm expense', href: '/farm/expenses' },
  { label: 'Flock health & vaccination', href: '/farm/health' },
];
const hrQuick: MobileSheetLink[] = [
  { label: 'Log shift attendance', href: '/hr/attendance' },
  { label: 'Capture piece-rate sheet', href: '/hr/piece-rate' },
  { label: 'Request leave', href: '/hr/leave' },
  { label: 'Request a staff loan', href: '/hr/loans-advances' },
  { label: 'Prepare payroll run', href: '/hr/payroll' },
  { label: 'Add an employee', href: '/hr/employees' },
];
const hrMore: MobileSheetLink[] = [
  { label: 'HR Dashboard', href: '/hr' },
  { label: 'Recruitment', href: '/hr/recruitment' },
  { label: 'Employees', href: '/hr/employees' },
  { label: 'Attendance', href: '/hr/attendance' },
  { label: 'Piece-Rate Sheets', href: '/hr/piece-rate' },
  { label: 'Leave & Relief', href: '/hr/leave' },
  { label: 'Loans & Advances', href: '/hr/loans-advances' },
  { label: 'Payroll', href: '/hr/payroll' },
  { label: 'Performance', href: '/hr/performance' },
  { label: 'Employee Relations', href: '/hr/relations' },
  { label: 'Offboarding', href: '/hr/offboarding' },
  { label: 'My HR Record', href: '/my-hr' },
];
const farmMore: MobileSheetLink[] = [
  { label: 'Farm Hub', href: '/farm' },
  { label: 'Flock Batches', href: '/farm/flocks' },
  { label: 'Daily Pen Logs', href: '/farm/daily-logs' },
  { label: 'Egg Collections', href: '/farm/eggs' },
  { label: 'Feed & Vet Store', href: '/farm/feed-vet' },
  { label: 'Health & Biosecurity', href: '/farm/health' },
  { label: 'Farm Gate Sales', href: '/farm/sales' },
  { label: 'Farm Expenses', href: '/farm/expenses' },
  { label: 'Daily report', href: '/farm/daily-report' },
  { label: 'Governance tickets', href: '/governance/tickets' },
];
export default function MobileBottomNav({ role, allowedHrefs, counts }: { role: 'HOD' | 'OPERATIONS_STAFF' | 'FARM_MANAGER' | 'HR_MANAGER'; allowedHrefs: string[]; counts: Record<string, number | null> }) {
  const isFarm = role === 'FARM_MANAGER';
  const isHr = role === 'HR_MANAGER';
  const [sheet, setSheet] = useState<Sheet>(null);
  const [editing, setEditing] = useState(false);
  const pathname = usePathname();
  useEffect(() => { setSheet(null); }, [pathname]);
  useEffect(() => {
    const update = () => { const el = document.activeElement; setEditing(el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))); };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const afterBlur = () => { timer = setTimeout(update, 0); };
    document.addEventListener('focusin', update); document.addEventListener('focusout', afterBlur);
    return () => { clearTimeout(timer); document.removeEventListener('focusin', update); document.removeEventListener('focusout', afterBlur); };
  }, []);
  const permitted = (items: MobileSheetLink[]) => items.filter(item => allowedHrefs.includes(item.href));
  // A href the shell does not track must render NO badge, exactly as the
  // Sidebar's `PendingBadge` does. `counts[item.href] ?? null` turned an absent
  // key into `null`, which this sheet prints as the word "Unavailable" — so
  // every untracked triage link claimed its count was unavailable when there
  // was simply nothing to count.
  const approvalLinks = permitted(triage).map(item =>
    Object.prototype.hasOwnProperty.call(counts, item.href)
      ? { ...item, count: counts[item.href] ?? null }
      : { ...item },
  );
  const knownCounts = approvalLinks.map(item => item.count);
  const aggregate = knownCounts.some(value => value === null) ? null : knownCounts.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const menu = permitted(NAV_SECTIONS.flatMap(section => section.items.map(item => ({ label: `${section.title} · ${item.label}`, href: item.href }))));
  const links = isHr
    ? sheet === 'quick' ? permitted(hrQuick) : permitted(hrMore)
    : isFarm
      ? sheet === 'quick' ? permitted(farmQuick) : permitted(farmMore)
      : sheet === 'quick' ? permitted(role === 'HOD' ? hodQuick : opsQuick) : sheet === 'approvals' ? approvalLinks : menu;
  const itemClass = 'flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 text-[10px] font-semibold text-slate-600 transition-colors duration-150 active:scale-95 aria-[current=page]:text-[#0A6B2C]';
  return <>
    <nav aria-label="Mobile navigation" className={`fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 items-end border-t border-slate-200/90 bg-white/92 px-1 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[0_-4px_20px_rgba(15,23,42,0.06)] backdrop-blur-lg lg:hidden print:hidden ${editing || sheet ? 'hidden' : ''}`}>
      {isHr ? <>
        <Link href="/hr" className={itemClass} aria-current={pathname === '/hr' ? 'page' : undefined}><LuLayoutDashboard size={20} />HR Hub</Link>
        {allowedHrefs.includes('/hr/employees') ? <Link href="/hr/employees" className={itemClass} aria-current={pathname.startsWith('/hr/employees') ? 'page' : undefined}><LuUsers size={20} />People</Link> : <span />}
        <button type="button" onClick={() => setSheet('quick')} className="mx-auto -mt-5 flex min-h-14 min-w-14 flex-col items-center justify-center rounded-2xl bg-[#111C09] p-2 text-[9px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(8,14,26,0.65)] ring-1 ring-inset ring-white/10 transition-transform duration-150 active:scale-95" aria-label="Log an HR action"><LuPlus size={23} />HR Desk</button>
        {allowedHrefs.includes('/hr/payroll') ? <Link href="/hr/payroll" className={itemClass} aria-current={pathname.startsWith('/hr/payroll') ? 'page' : undefined}><LuWallet size={20} />Payroll</Link> : <span />}
        <button type="button" className={itemClass} onClick={() => setSheet('menu')}><LuMenu size={20} />More</button>
      </> : isFarm ? <>
        <Link href="/farm" className={itemClass} aria-current={pathname === '/farm' ? 'page' : undefined}><LuLayoutDashboard size={20} />Farm Hub</Link>
        {allowedHrefs.includes('/farm/daily-logs') ? <Link href="/farm/daily-logs" className={itemClass} aria-current={pathname === '/farm/daily-logs' ? 'page' : undefined}><LuNotebookPen size={20} />Pen Log</Link> : <span />}
        <button type="button" onClick={() => setSheet('quick')} className="mx-auto -mt-5 flex min-h-14 min-w-14 flex-col items-center justify-center rounded-2xl bg-[#111C09] p-2 text-[9px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(8,14,26,0.65)] ring-1 ring-inset ring-white/10 transition-transform duration-150 active:scale-95" aria-label="Log a farm action"><LuPlus size={23} />Farm Log</button>
        {allowedHrefs.includes('/farm/eggs') ? <Link href="/farm/eggs" className={itemClass} aria-current={pathname === '/farm/eggs' ? 'page' : undefined}><LuEgg size={20} />Eggs</Link> : <span />}
        <button type="button" className={itemClass} onClick={() => setSheet('menu')}><LuMenu size={20} />More</button>
      </> : <>
      <Link href="/dashboard/stock" className={itemClass} aria-current={pathname === '/dashboard/stock' ? 'page' : undefined}><LuLayoutDashboard size={20} />{role === 'HOD' ? 'Ops Hub' : 'Floor Hub'}</Link>
      {role === 'HOD' ? <button type="button" className={itemClass} onClick={() => setSheet('approvals')}><span className="relative"><LuClipboardCheck size={20} /><span className="absolute -right-5 -top-2 rounded-full bg-amber-100 px-1 text-[10px] tabular-nums text-amber-900">{aggregate === null ? '!' : aggregate}</span></span>Approvals</button> : allowedHrefs.includes('/procurement/stock-purchases') ? <Link href="/procurement/stock-purchases" className={itemClass}><LuPackagePlus size={20} />Receive</Link> : <span />}
      <button type="button" onClick={() => setSheet('quick')} className="mx-auto -mt-5 flex min-h-14 min-w-14 flex-col items-center justify-center rounded-2xl bg-[#111C09] p-2 text-[9px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(8,14,26,0.65)] ring-1 ring-inset ring-white/10 transition-transform duration-150 active:scale-95" aria-label={role === 'HOD' ? 'Supervise' : 'Quick log'}><LuPlus size={23} />{role === 'HOD' ? 'Supervise' : 'Quick Log'}</button>
      {role === 'HOD' && allowedHrefs.includes('/finance/expenses') ? <Link href="/finance/expenses" className={itemClass}><LuReceipt size={20} />Factory Cash</Link> : role !== 'HOD' && allowedHrefs.includes('/inventory/daily-cleaning') ? <Link href="/inventory/daily-cleaning" className={itemClass}><LuFactory size={20} />Milling</Link> : <span />}
      <button type="button" className={itemClass} onClick={() => setSheet('menu')}><LuMenu size={20} />{role === 'HOD' ? 'Menu' : 'More'}</button>
      </>}
    </nav>
    <MobileQuickActionSheet title={isHr ? (sheet === 'quick' ? 'HR quick action' : 'HR menu') : isFarm ? (sheet === 'quick' ? 'Log a farm action' : 'Farm menu') : sheet === 'quick' ? (role === 'HOD' ? 'Supervise' : 'Quick log') : sheet === 'approvals' ? 'Approvals triage' : 'Workspace menu'} links={links} open={sheet !== null} onClose={() => setSheet(null)} showAccount={sheet === 'menu'} />
  </>;
}
