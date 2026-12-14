'use client';

import { useState, type ReactNode } from 'react';

import Sidebar from '@/components/layout/Sidebar';
import Topbar from '@/components/layout/Topbar';

export default function DashboardShell({
  userName, userRole, roleKey, allowedHrefs, children,
}: {
  userName: string; userRole: string; roleKey: string; allowedHrefs: string[]; children: ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  return (
    <div className="min-h-screen bg-[#f4f7f6]">
      <Sidebar userName={userName} userRole={userRole} roleKey={roleKey} allowedHrefs={allowedHrefs} mobileOpen={mobileOpen} onCloseMobile={() => setMobileOpen(false)} />
      <div className="flex min-h-screen flex-col lg:pl-[17rem]">
        <Topbar onOpenMobile={() => setMobileOpen(true)} />
        <main data-cfo-main="true" className="flex-1 px-4 py-6 sm:px-6 lg:px-9 lg:py-8">
          <div className="mx-auto w-full max-w-[1440px]">{children}</div>
        </main>
        <footer data-cfo-chrome="true" className="border-t border-cfo-line px-4 py-3 text-[11px] text-cfo-muted sm:px-6 lg:px-8">
          <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-2">
            <span>© {new Date().getFullYear()} Pluck Agro Allied Limited · Workspace</span>
            <span>All amounts in NGN unless stated · Canonical weight unit: KG</span>
          </div>
        </footer>
      </div>
    </div>
  );
}
