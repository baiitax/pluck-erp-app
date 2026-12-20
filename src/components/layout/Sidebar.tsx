'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  BsArrowLeftRight, BsBank, BsBoxSeam, BsBriefcase, BsCalculator, BsCashCoin,
  BsClipboardCheck, BsClipboardData, BsCurrencyDollar, BsDroplet, BsFileEarmarkText,
  BsFileSpreadsheet, BsGraphUpArrow, BsGrid1X2, BsPersonBadge, BsPiggyBank, BsReceipt,
  BsShop, BsSpeedometer2, BsTruck, BsWallet2, BsX, BsListCheck, BsWater, BsClipboard2Check,
  BsBoxes, BsJournalText, BsFileEarmarkRichtext, BsPeople, BsCheck2Circle, BsTicketPerforated,
  BsCashStack, BsBuilding, BsChevronLeft, BsChevronRight, BsBoxArrowLeft,
  BsFileEarmarkPdf, BsEggFried, BsShieldCheck, BsHouseDoor, BsCartCheck, BsPen,
  BsBook, BsJournalBookmark, BsBank2, BsCheck2Square, BsReceiptCutoff, BsFileEarmarkSpreadsheet,
  BsPercent, BsBarChartSteps, BsMagic, BsListNested,
  BsPersonVcard, BsCalendarCheck, BsCash, BsPersonWorkspace, BsClipboardMinus,
  BsPersonExclamation, BsBoxArrowRight, BsPersonCircle, BsClipboardPlus, BsHammer,
} from 'react-icons/bs';
import type { IconType } from 'react-icons';
import { logoutAction } from '@/actions/auth-actions';
import PluckAgroLogo from '@/components/brand/PluckAgroLogo';
import { NAV_SECTIONS, type NavIconName } from '@/lib/nav';
import { ROLE_LANDING } from '@/lib/route-access';
import type { Role } from '@/lib/rbac';
import PortalModeToggle, { type PortalBadgesProp } from '@/components/layout/PortalModeToggle';

const ICONS: Record<NavIconName, IconType> = {
  dashboard: BsSpeedometer2, stock: BsBoxSeam, milling: BsDroplet, liquidity: BsWater,
  report: BsFileSpreadsheet, closing: BsJournalText, supplier: BsBuilding, advance: BsCashCoin,
  purchase: BsBoxes, approve: BsCheck2Circle, product: BsGrid1X2, cleaning: BsDroplet,
  transfer: BsArrowLeftRight, count: BsClipboard2Check, reconcile: BsClipboardCheck,
  calculator: BsCalculator, customer: BsPeople, po: BsClipboardData, payment: BsCashStack,
  dispatch: BsTruck, waybill: BsFileEarmarkText, export: BsFileEarmarkRichtext, waste: BsShop,
  bank: BsBank, fx: BsCurrencyDollar, instruction: BsListCheck, imprest: BsWallet2,
  investment: BsGraphUpArrow, asset: BsBriefcase, expense: BsReceipt, payable: BsPiggyBank,
  ticket: BsTicketPerforated, users: BsPersonBadge, profile: BsPersonBadge, documents: BsFileEarmarkPdf,
  // Poultry farm division — one glyph per farm page so the farm rail reads at
  // a glance: hub, flock, pen log, eggs, feed store, health, gate sales, cash.
  farm: BsHouseDoor, flock: BsEggFried, penlog: BsPen, eggs: BsEggFried,
  feed: BsBoxSeam, health: BsShieldCheck, farmsale: BsCartCheck, farmexpense: BsCashStack,
  // Accounting module (0022)
  gl: BsBook, ledger: BsListNested, journal: BsJournalBookmark, bankfeed: BsBank2,
  recon: BsCheck2Square, bill: BsReceiptCutoff, invoice: BsFileEarmarkSpreadsheet,
  tax: BsPercent, budget: BsBarChartSteps, wizard: BsMagic,
  // HR portal (0026) — one glyph per HR page.
  hr: BsPersonWorkspace, recruit: BsClipboardPlus, employee: BsPersonVcard, attendance: BsCalendarCheck,
  pieceRate: BsHammer, leave: BsCalendarCheck, loan: BsCash, payroll: BsCashStack,
  performance: BsClipboardMinus, relations: BsPersonExclamation, offboarding: BsBoxArrowRight, myHr: BsPersonCircle,
};

interface SidebarProps {
  userName: string; userRole: string; roleKey: string; allowedHrefs: string[];
  pendingCounts: Record<string, number | null>;
  portalBadges?: PortalBadgesProp;
  mobileOpen: boolean; onCloseMobile: () => void; rail: boolean; onToggleRail: () => void;
}
interface Flyout { id: string; top: number; left: number }

function PendingBadge({ href, counts }: { href: string; counts: Record<string, number | null> }) {
  if (!Object.prototype.hasOwnProperty.call(counts, href)) return null;
  const value = counts[href];
  if (value === 0) return null;
  if (value === null || value === undefined) return <span aria-label="Pending count unavailable" title="Pending count unavailable" className="ml-auto rounded-full bg-amber-400/15 px-1.5 text-[10px] font-semibold text-amber-300 ring-1 ring-inset ring-amber-400/25">!</span>;
  return <span aria-label={`${value} pending`} className="num ml-auto rounded-full bg-amber-400/15 px-1.5 text-[10px] font-semibold text-amber-300 ring-1 ring-inset ring-amber-400/25">{value}</span>;
}

export default function Sidebar({ userName, userRole, roleKey, allowedHrefs, pendingCounts, portalBadges, mobileOpen, onCloseMobile, rail, onToggleRail }: SidebarProps) {
  const pathname = usePathname() ?? '/';
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [flyout, setFlyout] = useState<Flyout | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aside = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const suppressFocusOpen = useRef(false);
  const allowed = new Set(allowedHrefs);
  const baseSections = NAV_SECTIONS.map(section => ({ ...section, items: section.items.filter(item => allowed.has(item.href)) })).filter(section => section.items.length > 0);
  // Portal mode: CFO/DIRECTOR in the Accounting & Recon mode see the accounting
  // suite FIRST in the rail; every other order is unchanged. ACCOUNTANT already
  // has accounting-only navigation, so nothing to re-order for that role.
  const showPortalToggle = (roleKey === 'DIRECTOR' || roleKey === 'CFO') && Boolean(portalBadges);
  const isAccountingRoute = pathname === '/accounting' || pathname.startsWith('/accounting/');
  const accountingFirst = showPortalToggle && isAccountingRoute;
  const sections = accountingFirst
    ? [...baseSections].sort((a, b) => (a.id === 'accounting' ? -1 : b.id === 'accounting' ? 1 : 0))
    : baseSections;
  const activeHref = sections.flatMap(section => section.items).filter(item => item.href === '/' ? pathname === '/' : pathname === item.href || pathname.startsWith(`${item.href}/`)).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const initials = userName.split(' ').filter(Boolean).map(part => part[0]).slice(0, 2).join('').toUpperCase() || 'PA';
  const isRail = rail && !mobileOpen;
  const activeSection = flyout && flyout.id !== 'account' ? sections.find(section => section.id === flyout.id) : undefined;

  const cancelClose = useCallback(() => { if (timer.current) clearTimeout(timer.current); timer.current = null; }, []);
  const scheduleClose = useCallback(() => { cancelClose(); timer.current = setTimeout(() => setFlyout(null), 180); }, [cancelClose]);
  const openFlyout = useCallback((id: string, element: HTMLElement) => {
    if (!rail || mobileOpen) return;
    if (suppressFocusOpen.current) { suppressFocusOpen.current = false; return; }
    cancelClose(); trigger.current = element;
    const box = element.getBoundingClientRect();
    setFlyout({ id, left: Math.max(80, box.right + 10), top: Math.max(12, Math.min(box.top, window.innerHeight - 220)) });
  }, [rail, mobileOpen, cancelClose]);
  useEffect(() => () => cancelClose(), [cancelClose]);
  useEffect(() => { setFlyout(null); }, [pathname, rail, mobileOpen]);
  useEffect(() => {
    if (!flyout) return;
    const close = () => setFlyout(null);
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, [flyout]);
  useEffect(() => {
    if (!mobileOpen) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    aside.current?.focus();
    return () => { before?.focus(); };
  }, [mobileOpen]);

  function trapMobileFocus(event: ReactKeyboardEvent<HTMLElement>) {
    if (!mobileOpen || event.key !== 'Tab' || !window.matchMedia('(max-width: 1023px)').matches) return;
    const targets = Array.from(aside.current?.querySelectorAll<HTMLElement>('a[href],button:not([disabled])') ?? []).filter(element => element.getClientRects().length > 0);
    if (!targets.length) { event.preventDefault(); return; }
    const first = targets[0]!; const last = targets[targets.length - 1]!;
    if (event.shiftKey && (document.activeElement === first || document.activeElement === aside.current)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  function enterFlyout(id: string, element: HTMLElement) {
    openFlyout(id, element);
    requestAnimationFrame(() => document.getElementById(`rail-flyout-${id}`)?.querySelector<HTMLElement>('a,button')?.focus());
  }

  return (
    <>
      {mobileOpen && <button type="button" aria-label="Close navigation" onClick={onCloseMobile} className="fixed inset-0 z-40 bg-slate-950/60 backdrop-blur-sm lg:hidden print:hidden" />}
      <aside ref={aside} tabIndex={-1} role={mobileOpen ? 'dialog' : undefined} aria-modal={mobileOpen ? true : undefined} aria-label={mobileOpen ? 'Navigation menu' : undefined} onKeyDown={trapMobileFocus} data-cfo-chrome="true" className={[
        'cfo-sidebar fixed inset-y-0 left-0 z-50 flex w-[264px] flex-col bg-gradient-to-b from-[#080E1A] via-[#111C09] to-[#2C4418] text-slate-300 ring-1 ring-inset ring-white/10 transition-[width,transform] duration-200 ease-out lg:translate-x-0 print:hidden',
        isRail ? 'lg:w-[72px]' : 'lg:w-[264px]', mobileOpen ? 'translate-x-0' : '-translate-x-full',
      ].join(' ')}>
        <button type="button" onClick={onToggleRail} title={`${rail ? 'Expand' : 'Collapse'} sidebar (Ctrl/⌘ + B)`} aria-label={`${rail ? 'Expand' : 'Collapse'} sidebar`} aria-expanded={!rail} className="absolute -right-3 top-7 z-10 hidden h-6 w-6 place-items-center rounded-full border border-white/15 bg-[#1E3110] text-white shadow-sm transition-colors duration-150 hover:bg-[#2C4418] lg:grid">
          {rail ? <BsChevronRight size={12} aria-hidden /> : <BsChevronLeft size={12} aria-hidden />}
        </button>
        <div className={`flex h-20 items-center border-b border-white/10 ${isRail ? 'justify-center px-2' : 'justify-between gap-2 px-4'}`}>
          <Link href={ROLE_LANDING[roleKey as Role] ?? '/'} onClick={onCloseMobile} className="flex min-w-0 items-center gap-3" aria-label="Pluck Agro workspace home">
            <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-xl bg-white"><PluckAgroLogo variant="dark" height={26} withWordmark={false} /></span>
            {!isRail && <span className="min-w-0 leading-tight"><span className="block truncate text-[13px] font-bold tracking-wide text-white">PLUCK AGRO</span><span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Allied Limited</span></span>}
          </Link>
          {!isRail && <button type="button" onClick={onCloseMobile} className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-white/5 lg:hidden" aria-label="Close navigation"><BsX size={20} /></button>}
        </div>
        {!isRail && showPortalToggle && roleKey && portalBadges ? (
          <div className="px-3 pt-4"><PortalModeToggle roleKey={roleKey} variant="sidebar" badges={portalBadges} /></div>
        ) : null}
        {!isRail && <div className="px-5 pt-5 pb-1"><p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-400">Your workspace</p><p className="mt-1 text-xs text-slate-400">Pages available to your role</p></div>}
        <nav aria-label="Primary" onScroll={() => setFlyout(null)} className={`cfo-scrollbar flex-1 overflow-y-auto py-4 ${isRail ? 'px-2' : 'px-3'}`}>
          {sections.map(section => {
            const SectionIcon = ICONS[section.icon];
            const sectionHasActive = section.items.some(item => activeHref === item.href);
            const hasPending = section.items.some(item => (pendingCounts[item.href] ?? 0) > 0);
            const pendingUnavailable = section.items.some(item => Object.prototype.hasOwnProperty.call(pendingCounts, item.href) && pendingCounts[item.href] === null);
            const isCollapsed = collapsed[section.id] ?? false;
            if (isRail) return <div key={section.id} className="mb-2 flex justify-center" onMouseLeave={scheduleClose}>
              <button type="button" title={section.title} aria-label={section.title} aria-expanded={flyout?.id === section.id} aria-controls={`rail-flyout-${section.id}`} onMouseEnter={event => openFlyout(section.id, event.currentTarget)} onFocus={event => openFlyout(section.id, event.currentTarget)} onBlur={scheduleClose} onClick={event => enterFlyout(section.id, event.currentTarget)} onKeyDown={event => { if (event.key === 'ArrowRight') { event.preventDefault(); enterFlyout(section.id, event.currentTarget); } }} className={`relative grid h-11 w-11 place-items-center rounded-xl transition-colors duration-150 ${sectionHasActive ? 'bg-[#0C8838]/25 text-white ring-1 ring-inset ring-[#0C8838]/45' : 'text-slate-400 hover:bg-white/5 hover:text-white'}`}>
                {sectionHasActive && <span className="absolute -left-1 top-1/2 h-6 w-1 -translate-y-1/2 rounded-r-full bg-[#00BC60]" aria-hidden />}<SectionIcon size={20} aria-hidden />{(hasPending || pendingUnavailable) && <span className={`absolute right-1 top-1 h-2 w-2 rounded-full ${pendingUnavailable ? 'bg-amber-300' : 'bg-amber-500'}`} aria-label={pendingUnavailable ? 'Some pending counts unavailable' : 'Pending approvals'} />}
              </button>
            </div>;
            return <div key={section.id} className="mb-4">
              <button type="button" onClick={() => setCollapsed(previous => ({ ...previous, [section.id]: !isCollapsed }))} aria-expanded={!isCollapsed} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-white/5">
                <SectionIcon size={12} className={sectionHasActive ? 'text-[#4ADE80]' : 'text-slate-500'} />
                <span className={`flex-1 text-[10px] font-bold uppercase tracking-[0.15em] ${sectionHasActive ? 'text-slate-200' : 'text-slate-500'}`}>{section.title}</span><BsChevronRight size={10} className={isCollapsed ? '' : 'rotate-90'} aria-hidden />
              </button>
              {!isCollapsed && <ul className="mt-1 space-y-0.5">{section.items.map(item => {
                const Icon = ICONS[item.icon]; const active = activeHref === item.href;
                return <li key={item.href}><Link href={item.href} onClick={onCloseMobile} aria-current={active ? 'page' : undefined} className={`relative flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[12.5px] font-medium transition-colors duration-150 ${active ? 'bg-[#0C8838]/25 text-white ring-1 ring-inset ring-[#0C8838]/45' : 'text-slate-400 hover:bg-white/5 hover:text-white'}`}>
                  {active && <span className="absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-[#00BC60]" aria-hidden />}<Icon size={15} aria-hidden /><span className="truncate">{item.label}</span><PendingBadge href={item.href} counts={pendingCounts} />
                </Link></li>;
              })}</ul>}
            </div>;
          })}
        </nav>
        <div className={`border-t border-white/10 py-3 ${isRail ? 'px-2' : 'px-3'}`} onMouseLeave={scheduleClose}>
          {isRail ? <button type="button" title={`${userName} · ${userRole}`} aria-label={`Account menu for ${userName}`} aria-expanded={flyout?.id === 'account'} aria-controls="rail-flyout-account" onMouseEnter={event => openFlyout('account', event.currentTarget)} onFocus={event => openFlyout('account', event.currentTarget)} onBlur={scheduleClose} onClick={event => enterFlyout('account', event.currentTarget)} onKeyDown={event => { if (event.key === 'ArrowRight') { event.preventDefault(); enterFlyout('account', event.currentTarget); } }} className="mx-auto grid h-10 w-10 place-items-center rounded-full bg-white/10 text-xs font-bold text-white">{initials}</button> : <div className="flex items-center gap-2"><Link href="/profile" onClick={onCloseMobile} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-1 hover:bg-white/5"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white/10 text-xs font-bold text-white">{initials}</span><span className="min-w-0 leading-tight"><span className="block truncate text-[12px] font-semibold text-white">{userName}</span><span className="block truncate text-[10px] text-slate-400">{userRole}</span></span></Link><form action={logoutAction}><button type="submit" aria-label="Sign out" title="Sign out" className="grid h-9 w-9 place-items-center rounded-lg text-slate-400 hover:bg-white/5 hover:text-white"><BsBoxArrowLeft size={16} /></button></form></div>}
        </div>
      </aside>
      {flyout && isRail && typeof document !== 'undefined' && createPortal(<div id={`rail-flyout-${flyout.id}`} role="group" aria-label={flyout.id === 'account' ? 'Account' : activeSection?.title} onMouseEnter={cancelClose} onMouseLeave={scheduleClose} onFocus={cancelClose} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) scheduleClose(); }} onKeyDown={event => { if (event.key === 'Escape') { cancelClose(); setFlyout(null); suppressFocusOpen.current = true; trigger.current?.focus(); } }} style={{ position: 'fixed', top: flyout.top, left: flyout.left, maxHeight: `calc(100vh - ${flyout.top + 12}px)` }} className="z-[100] w-64 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-2 text-slate-700 shadow-xl print:hidden">
        {activeSection ? <><p className="px-3 py-2 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">{activeSection.title}</p>{activeSection.items.map(item => { const Icon = ICONS[item.icon]; return <Link key={item.href} href={item.href} aria-current={activeHref === item.href ? 'page' : undefined} onClick={() => setFlyout(null)} className={`flex items-center gap-3 rounded-lg px-3 py-2 text-xs font-semibold ${activeHref === item.href ? 'bg-[#0C8838]/10 text-[#0A6B2C]' : 'hover:bg-slate-50'}`}><Icon size={15} aria-hidden /><span className="min-w-0 flex-1">{item.label}</span><PendingBadge href={item.href} counts={pendingCounts} /></Link>; })}</> : <><p className="truncate px-3 pt-2 text-sm font-bold text-slate-900">{userName}</p><p className="px-3 pb-2 text-xs text-slate-500">{userRole}</p><Link href="/profile" onClick={() => setFlyout(null)} className="block rounded-lg px-3 py-2 text-xs font-semibold hover:bg-slate-50">My profile</Link><form action={logoutAction}><button type="submit" className="w-full rounded-lg px-3 py-2 text-left text-xs font-semibold hover:bg-slate-50">Sign out</button></form></>}
      </div>, document.body)}
    </>
  );
}
