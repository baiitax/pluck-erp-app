'use client';

import Link from 'next/link';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import {
  BsArrowLeftRight, BsBank, BsBoxSeam, BsBriefcase, BsCalculator, BsCashCoin,
  BsClipboardCheck, BsClipboardData, BsCurrencyDollar, BsDroplet, BsFileEarmarkText,
  BsFileSpreadsheet, BsGraphUpArrow, BsGrid1X2, BsPersonBadge, BsPiggyBank, BsReceipt,
  BsShop, BsSpeedometer2, BsTruck, BsWallet2, BsX, BsListCheck, BsWater, BsClipboard2Check,
  BsBoxes, BsJournalText, BsFileEarmarkRichtext, BsPeople, BsCheck2Circle, BsTicketPerforated,
  BsCashStack, BsBuilding,
} from 'react-icons/bs';
import type { IconType } from 'react-icons';

import { NAV_SECTIONS, type NavIconName } from '@/lib/nav';
import { ROLE_LANDING } from '@/lib/route-access';
import type { Role } from '@/lib/rbac';

const ICONS: Record<NavIconName, IconType> = {
  dashboard: BsSpeedometer2, stock: BsBoxSeam, milling: BsDroplet, liquidity: BsWater,
  report: BsFileSpreadsheet, closing: BsJournalText, supplier: BsBuilding, advance: BsCashCoin,
  purchase: BsBoxes, approve: BsCheck2Circle, product: BsGrid1X2, cleaning: BsDroplet,
  transfer: BsArrowLeftRight, count: BsClipboard2Check, reconcile: BsClipboardCheck,
  calculator: BsCalculator, customer: BsPeople, po: BsClipboardData, payment: BsCashStack,
  dispatch: BsTruck, waybill: BsFileEarmarkText, export: BsFileEarmarkRichtext, waste: BsShop,
  bank: BsBank, fx: BsCurrencyDollar, instruction: BsListCheck, imprest: BsWallet2,
  investment: BsGraphUpArrow, asset: BsBriefcase, expense: BsReceipt, payable: BsPiggyBank,
  ticket: BsTicketPerforated, users: BsPersonBadge, profile: BsPersonBadge,
};

function isActive(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';
  // `/procurement/stock-purchases` must not match `/approve` child
  return pathname === href;
}

export interface SidebarProps {
  userName: string;
  userRole: string;
  roleKey: string;
  allowedHrefs: string[];
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

export default function Sidebar({ userName, userRole, roleKey, allowedHrefs, mobileOpen = false, onCloseMobile }: SidebarProps) {
  const pathname = usePathname() ?? '/';
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const allowed = new Set(allowedHrefs);

  const sections = NAV_SECTIONS.map((s) => ({ ...s, items: s.items.filter((i) => allowed.has(i.href)) })).filter((s) => s.items.length > 0);

  const activeHref = sections.flatMap((s) => s.items).filter((i) => isActive(pathname, i.href) || (i.href !== '/' && pathname.startsWith(`${i.href}/`))).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const initials = userName.split(' ').map((p) => p[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || 'PA';

  return (
    <>
      {mobileOpen && (
        <button type="button" aria-label="Close navigation" onClick={onCloseMobile} className="fixed inset-0 z-40 bg-cfo-navy/50 backdrop-blur-[2px] lg:hidden" />
      )}
      <aside
        data-cfo-chrome="true"
        className={[
          'cfo-sidebar fixed inset-y-0 left-0 z-50 flex w-[17rem] flex-col border-r border-white/5 bg-cfo-navy text-slate-300 transition-transform duration-200 lg:translate-x-0',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
        ].join(' ')}
      >
        <div className="flex items-center justify-between gap-3 border-b border-white/5 px-4 py-4">
          <Link href={ROLE_LANDING[roleKey as Role] ?? '/'} className="flex items-center gap-3" onClick={onCloseMobile}>
            <span className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-xl bg-white"><Image src="/brand/pluck-agro-symbol.jpg" width={44} height={44} alt="" className="h-full w-full object-contain" /></span>
            <span className="leading-tight">
              <span className="block text-[13px] font-bold tracking-wide text-white">PLUCK AGRO</span>
              <span className="block text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-400">Allied Limited</span>
            </span>
          </Link>
          <button type="button" onClick={onCloseMobile} className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-white/5 hover:text-white lg:hidden" aria-label="Close navigation">
            <BsX size={18} />
          </button>
        </div>

        <div className="px-5 pt-5 pb-1"><p className="text-[10px] font-bold uppercase tracking-[0.2em] text-emerald-300/80">Your workspace</p><p className="mt-1 text-xs text-slate-400">Pages available to your role</p></div>
        <nav aria-label="Primary" className="cfo-scrollbar flex-1 overflow-y-auto px-3 py-4">
          {sections.map((section) => {
            const SectionIcon = ICONS[section.icon];
            const isCollapsed = collapsed[section.id] ?? false;
            const sectionHasActive = section.items.some((item) => activeHref === item.href);

            return (
              <div key={section.id} className="mb-4">
                <button type="button" onClick={() => setCollapsed((p) => ({ ...p, [section.id]: !isCollapsed }))} aria-expanded={!isCollapsed} className="group flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left">
                  <SectionIcon size={12} className={sectionHasActive ? 'text-emerald-300' : 'text-slate-500 group-hover:text-slate-300'} />
                  <span className={['flex-1 text-[10px] font-bold uppercase tracking-[0.16em]', sectionHasActive ? 'text-slate-200' : 'text-slate-500 group-hover:text-slate-300'].join(' ')}>{section.title}</span>
                  <span className={['text-[10px] text-slate-600 transition-transform', isCollapsed ? '' : 'rotate-90'].join(' ')} aria-hidden>▸</span>
                </button>

                {!isCollapsed && (
                  <ul className="mt-1 space-y-0.5">
                    {section.items.map((item) => {
                      const Icon = ICONS[item.icon];
                      const active = activeHref === item.href;
                      return (
                        <li key={item.href}>
                          <Link
                            href={item.href}
                            onClick={onCloseMobile}
                            aria-current={active ? 'page' : undefined}
                            className={[
                              'group relative flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[12.5px] font-medium transition-colors',
                              active ? 'bg-emerald-400/15 text-white ring-1 ring-inset ring-emerald-300/20' : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-100',
                            ].join(' ')}
                          >
                            <span aria-hidden className={['absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-emerald-300 transition-opacity', active ? 'opacity-100' : 'opacity-0'].join(' ')} />
                            <Icon size={14} className={active ? 'text-emerald-300' : 'text-slate-500 group-hover:text-slate-300'} aria-hidden />
                            <span className="truncate">{item.label}</span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        </nav>

        <div className="border-t border-white/5 px-3 py-3">
          <Link href="/profile" onClick={onCloseMobile} className="flex items-center gap-3 rounded-lg px-1 py-1 hover:bg-white/[0.04]">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white/[0.07] text-xs font-bold text-white">{initials}</span>
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-[12.5px] font-semibold text-white">{userName}</p>
              <p className="truncate text-[10.5px] text-slate-400">{userRole}</p>
            </div>
          </Link>
        </div>
      </aside>
    </>
  );
}
