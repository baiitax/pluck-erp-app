'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import Sidebar from '@/components/layout/Sidebar';
import Topbar from '@/components/layout/Topbar';
import MobileBottomNav from '@/components/layout/MobileBottomNav';
import CommandPalette from '@/components/ui/CommandPalette';
import ToastViewport from '@/components/ui/ToastViewport';
import { isSidebarShortcut, sidebarCookie } from '@/lib/sidebar-preference';
import type { PortalBadgesProp } from '@/components/layout/PortalModeToggle';

export interface PeriodStatusProp {
  status: 'OPEN' | 'CLOSED' | 'UPCOMING';
  label: string;
  windowLabel?: string;
}

export default function DashboardShell({
  userName, userRole, roleKey, allowedHrefs, initialRail, pendingCounts, fx, pendingApprovals, periodStatus, portalBadges, children,
}: {
  userName: string; userRole: string; roleKey: string; allowedHrefs: string[]; initialRail: boolean;
  pendingCounts: Record<string, number | null>;
  fx?: { rate: string; asOf: string } | null;
  pendingApprovals?: number;
  /** Real state of the reporting period, resolved server-side (lib/period.ts). */
  periodStatus?: PeriodStatusProp;
  /** Accounting-mode badge total for the CFO/DIRECTOR portal toggle. */
  portalBadges?: PortalBadgesProp;
  children: ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [rail, setRail] = useState(initialRail);
  const pathname = usePathname();
  const showDock = (roleKey === 'HOD' || roleKey === 'OPERATIONS_STAFF') && allowedHrefs.includes('/dashboard/stock');
  // The Farm Manager gets its own five-slot dock (Farm Hub, Pen Log, raised
  // "+ Farm Log" FAB, Egg & Sales, More) — see MobileBottomNav.
  const showFarmDock = roleKey === 'FARM_MANAGER' && allowedHrefs.includes('/farm');
  // The HR Manager's five-slot dock (HR Hub, People, raised "+ HR Desk" FAB,
  // Payroll, More) — see MobileBottomNav.
  const showHrDock = roleKey === 'HR_MANAGER' && allowedHrefs.includes('/hr');

  const toggleRail = useCallback(() => {
    const next = !rail;
    setRail(next);
    document.cookie = sidebarCookie(next, location.protocol === 'https:');
  }, [rail]);

  useEffect(() => { setMobileOpen(false); }, [pathname]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const editing = target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '');
      if (isSidebarShortcut(event, Boolean(editing))) {
        event.preventDefault(); toggleRail();
      }
      if (event.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [toggleRail]);

  return (
    <div className="min-h-screen bg-cfo-bg">
      <Sidebar userName={userName} userRole={userRole} roleKey={roleKey} allowedHrefs={allowedHrefs} pendingCounts={pendingCounts} portalBadges={portalBadges} mobileOpen={mobileOpen} onCloseMobile={() => setMobileOpen(false)} rail={rail} onToggleRail={toggleRail} />
      <div className={`flex min-h-screen flex-col transition-[padding] duration-200 ease-out print:!pl-0 ${rail ? 'lg:pl-[72px]' : 'lg:pl-[264px]'}`}>
        <Topbar onOpenMobile={() => setMobileOpen(true)} fx={fx} pendingApprovals={pendingApprovals} periodStatus={periodStatus} roleKey={roleKey} portalBadges={portalBadges} />
        <main data-cfo-main="true" className={`min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-9 lg:py-8 ${showDock || showFarmDock || showHrDock ? 'pb-24 lg:pb-10' : ''}`}>
          <div className="mx-auto w-full max-w-[1440px]">{children}</div>
        </main>
        <footer data-cfo-chrome="true" className="border-t border-cfo-line px-4 py-3 text-[11px] text-cfo-muted sm:px-6 lg:px-8 print:hidden">
          <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-2">
            <span>© {new Date().getFullYear()} Pluck Agro Allied Limited · Workspace</span>
            <span>All amounts in NGN unless stated · Canonical weight unit: KG</span>
          </div>
        </footer>
      </div>
      <CommandPalette allowedHrefs={allowedHrefs} />
      <ToastViewport />
      {showDock && <MobileBottomNav role={roleKey as 'HOD' | 'OPERATIONS_STAFF'} allowedHrefs={allowedHrefs} counts={pendingCounts} />}
      {showFarmDock && <MobileBottomNav role="FARM_MANAGER" allowedHrefs={allowedHrefs} counts={pendingCounts} />}
      {showHrDock && <MobileBottomNav role="HR_MANAGER" allowedHrefs={allowedHrefs} counts={pendingCounts} />}
    </div>
  );
}
