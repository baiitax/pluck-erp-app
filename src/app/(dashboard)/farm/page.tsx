import type { Metadata } from 'next';
import Link from 'next/link';
import { BsArrowRight } from 'react-icons/bs';

import { FarmHero, FarmStat, FarmStatus, FarmSubnav } from '@/components/farm/FarmNav';
import { NewFlockDrawer } from '@/components/farm/FarmActionDrawers';
import { sessionCan } from '@/lib/session';
import { db } from '@/lib/db';
import { moneyNGN, toDecimal } from '@/lib/money';
import { requireFarmOrRedirect } from '@/lib/session';
import { resolveFarmScope, siteScopeWhere } from '@/lib/farm-scope';
import { eggsToCrates } from '@/services/poultry-engine';

export const metadata: Metadata = { title: 'Farm Hub' };

/**
 * `/farm` — the Farm Manager's landing page and the portal into the eight
 * operational pages. Scoped to the manager's assigned sites.
 */
export default async function FarmHubPage() {
  const session = await requireFarmOrRedirect();
  const scope = await resolveFarmScope(session);
  const siteWhere = siteScopeWhere(scope);

  const canCapture = sessionCan(session, 'farm.capture');
  const [flocks, logs, eggRows, eggStocks, sales, pendingSales, houses, stores, drawerSites, drawerHouses] = await Promise.all([
    db.flockBatch.findMany({ where: siteWhere, include: { poultryHouse: { select: { name: true } }, farmSite: { select: { siteCode: true } } }, orderBy: { intakeDate: 'desc' } }),
    db.dailyFlockLog.findMany({ where: { logDate: { gte: daysAgo(7) } }, orderBy: { logDate: 'desc' }, take: 10, include: { flockBatch: { select: { batchRef: true } } } }),
    db.dailyEggCollection.findMany({ where: { ...siteWhere, collectionDate: { gte: daysAgo(7) } }, orderBy: { collectionDate: 'desc' }, take: 100 }),
    db.eggRoomStock.findMany({ where: siteWhere ? { farmSiteId: siteWhere.farmSiteId } : {} }),
    db.farmSaleOrder.findMany({ where: { ...siteWhere, saleDate: { gte: daysAgo(30) } }, select: { totalAmountNgn: true, approvalStatus: true } }),
    db.farmSaleOrder.count({ where: { ...siteWhere, approvalStatus: 'PENDING' } }),
    db.poultryHouse.findMany({ where: siteWhere ? { farmSiteId: siteWhere.farmSiteId } : {}, select: { id: true, currentBirdCount: true, birdCapacity: true } }),
    db.farmInputItem.findMany({ where: siteWhere ? { farmSiteId: siteWhere.farmSiteId } : {}, select: { category: true, currentQty: true } }),
    db.farmSite.findMany({ where: scope.allSites ? { isActive: true } : { id: { in: scope.siteIds } }, select: { id: true, siteCode: true, name: true }, orderBy: { siteCode: 'asc' } }),
    db.poultryHouse.findMany({ where: scope.allSites ? { isActive: true } : { farmSiteId: { in: scope.siteIds }, isActive: true }, select: { id: true, name: true, houseCode: true, farmSiteId: true } }),
  ]);

  const liveBirds = flocks.filter((f) => f.status !== 'DEPLETED' && f.status !== 'REJECTED').reduce((a, f) => a + f.currentLiveBirds, 0);
  const biologicalAsset = flocks.filter((f) => f.status !== 'DEPLETED' && f.status !== 'REJECTED').reduce((a, f) => a.plus(toDecimal(f.carryingBiologicalValueNgn)), toDecimal(0));
  const eggs7d = eggRows.reduce((a, r) => a + r.totalEggsCollected, 0);
  const eggRoom = eggStocks.reduce((a, s) => a + s.availableEggs, 0);
  const sales30 = sales.filter((s) => s.approvalStatus === 'APPROVED').reduce((a, s) => a.plus(toDecimal(s.totalAmountNgn)), toDecimal(0));
  const feedKg = stores.filter((s) => s.category === 'FINISHED_FEED').reduce((a, s) => a.add(toDecimal(s.currentQty)), toDecimal(0));
  const crates = eggsToCrates(eggs7d);

  const daysWithLogs = new Set(logs.map((l) => l.logDate.toISOString().slice(0, 10))).size;
  const activeFlocks = flocks.filter((f) => !['DEPLETED', 'REJECTED', 'PENDING_APPROVAL'].includes(String(f.status)));

  return (
    <div className="space-y-5 text-[#14200D]">
      <FarmHero
        title="Farm Hub"
        subtitle="Daily view of the poultry division — live birds, egg production and the store. Everything below is scoped to the site(s) you are appointed to."
        badge={<span className="rounded-full bg-[#00BC60]/20 px-2.5 py-1 text-[11px] font-bold text-[#00BC60] ring-1 ring-inset ring-[#00BC60]/30">{scope.allSites ? 'All sites' : `${scope.siteIds.length} site${scope.siteIds.length === 1 ? '' : 's'}`}</span>}
        actions={canCapture ? <NewFlockDrawer sites={drawerSites} houses={drawerHouses} /> : undefined}
      >
        <div className="border-t border-white/10 px-5 py-3 sm:px-6">
          <FarmSubnav current="/farm" />
        </div>
      </FarmHero>

      <section aria-label="Farm indicators" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <FarmStat label="Live birds" value={liveBirds.toLocaleString()} sub={`${activeFlocks.length} active flock(s)`} tone="good" />
        <FarmStat label="Biological asset (IAS 41)" value={moneyNGN(biologicalAsset, { code: false })} sub="Carrying value at cost / amortized" />
        <FarmStat label="Eggs collected · 7 days" value={`${eggs7d.toLocaleString()} eggs`} sub={eggs7d > 0 ? `${crates.crates} crates${crates.loose ? ` + ${crates.loose} loose` : ''}` : 'No collections'} />
        <FarmStat label="Egg room on hand" value={`${eggRoom.toLocaleString()} eggs`} sub={`${eggsToCrates(eggRoom).crates} crates + ${eggsToCrates(eggRoom).loose} loose`} />
        <FarmStat label="Feed on hand" value={`${feedKg.toNumber().toLocaleString('en-GB', { maximumFractionDigits: 0 })} kg`} sub="Finished feed store" />
        <FarmStat label="Farm gate sales · 30 days" value={moneyNGN(sales30, { code: false })} sub={`${sales.filter((s) => s.approvalStatus === 'APPROVED').length} approved orders`} />
        <FarmStat label="Sales awaiting approval" value={String(pendingSales)} sub="CFO/Director sign-off" tone={pendingSales > 0 ? 'warn' : 'neutral'} />
        <FarmStat label="Pen logs this week" value={String(daysWithLogs)} sub="Days with a recorded log" />
        <FarmStat
          label="Intake headcount · 7 days"
          value={flocks.filter((f) => f.intakeDate >= daysAgo(7)).reduce((a, f) => a + f.initialBirdCount, 0).toLocaleString()}
          sub="Day-old chicks received (New Flock Batch)"
        />
      </section>

      <p className="rounded-xl border border-[#DDE3DA] bg-[#EFF3ED] px-4 py-2.5 text-[11.5px] leading-5 text-[#5F6B57]">
        <strong className="font-semibold text-[#14200D]">Where intake is captured:</strong> a new batch of day-old chicks is recorded with
        {' '}<span className="font-semibold">New Flock Batch</span> — the form asks for the intake headcount (heads received),
        the intake date and the DOC cost per bird, then sends the flock for the CFO to capitalise into 1550.
        {' '}
        <Link href="/farm/flocks" className="font-semibold text-[#0C8838] hover:underline">Open Flock Batches →</Link>
      </p>

      {/* Eight portal cards */}
      <section aria-label="Farm sections" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {PORTALS.map((p) => (
          <Link
            key={p.href}
            href={p.href}
            className="group flex min-h-[92px] flex-col justify-between rounded-xl border border-[#DDE3DA] bg-white p-4 transition-colors hover:border-[#0C8838] hover:bg-[#F5F7F4]"
          >
            <div>
              <p className="text-[13px] font-bold text-[#14200D]">{p.label}</p>
              <p className="mt-1 text-[11.5px] leading-4 text-[#5F6B57]">{p.blurb}</p>
            </div>
            <span className="mt-2 inline-flex items-center gap-1 text-[11.5px] font-bold text-[#0C8838] group-hover:gap-2 transition-all">
              Open <BsArrowRight size={11} aria-hidden />
            </span>
          </Link>
        ))}
      </section>

      {/* Active flocks + recent pen logs */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
          <header className="flex items-center justify-between border-b border-[#DDE3DA] px-4 py-2.5">
            <h2 className="text-[13px] font-bold text-[#14200D]">Active flocks</h2>
            <Link href="/farm/flocks" className="text-[11.5px] font-bold text-[#0C8838] hover:underline">All flocks →</Link>
          </header>
          {activeFlocks.length === 0 ? (
            <p className="px-4 py-6 text-[13px] text-[#5F6B57]">No active flocks. Open Flock Batches to create the first intake.</p>
          ) : (
            <div className="overflow-x-auto print:overflow-visible">
              <table className="cfo-table">
                <thead><tr><th>Batch</th><th>House</th><th className="text-right">Live birds</th><th className="text-right">Carrying</th><th>Status</th></tr></thead>
                <tbody>
                  {activeFlocks.slice(0, 8).map((f) => (
                    <tr key={f.id}>
                      <td className="font-mono text-[11px] font-semibold">{f.batchRef}</td>
                      <td className="text-[11.5px]">{f.poultryHouse.name}</td>
                      <td className="cfo-num">{f.currentLiveBirds.toLocaleString()}</td>
                      <td className="cfo-num">{moneyNGN(f.carryingBiologicalValueNgn, { code: false })}</td>
                      <td><FarmStatus status={String(f.status)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
          <header className="flex items-center justify-between border-b border-[#DDE3DA] px-4 py-2.5">
            <h2 className="text-[13px] font-bold text-[#14200D]">Recent pen logs</h2>
            <Link href="/farm/daily-logs" className="text-[11.5px] font-bold text-[#0C8838] hover:underline">All logs →</Link>
          </header>
          {logs.length === 0 ? (
            <p className="px-4 py-6 text-[13px] text-[#5F6B57]">No pen logs recorded in the last seven days.</p>
          ) : (
            <div className="overflow-x-auto print:overflow-visible">
              <table className="cfo-table">
                <thead><tr><th>Date</th><th>Batch</th><th className="text-right">Mortality</th><th className="text-right">Closing</th><th>Flag</th></tr></thead>
                <tbody>
                  {logs.map((l) => (
                    <tr key={l.id}>
                      <td className="text-[11.5px]">{l.logDate.toLocaleDateString('en-GB')}</td>
                      <td className="font-mono text-[11px]">{l.flockBatch.batchRef}</td>
                      <td className="cfo-num">{l.mortalityCount}</td>
                      <td className="cfo-num">{l.closingBirds.toLocaleString()}</td>
                      <td>{l.isAbnormalMortality ? <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-800">ABNORMAL</span> : <span className="text-[11px] text-[#5F6B57]">normal</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <p className="text-[11px] leading-5 text-[#5F6B57]">
        Biological assets are stated at cost less accumulated amortization (IAS 41). Egg-room stock is carried at moving-average cost (IAS 2). All figures are scoped to your appointed site(s).
      </p>
    </div>
  );
}

const PORTALS = [
  { href: '/farm/flocks', label: 'Flock Batches', blurb: 'Intake, point of lay, lifecycle and per-batch carrying value.' },
  { href: '/farm/daily-logs', label: 'Daily Pen Logs', blurb: 'Headcount, mortality, feed, water and medication by house.' },
  { href: '/farm/eggs', label: 'Egg Collections', blurb: 'Shifts, grades and the transfer of laying cost to the egg room.' },
  { href: '/farm/feed-vet', label: 'Feed & Vet Store', blurb: 'Feed, grain, vaccine and medication receipts at moving-average cost.' },
  { href: '/farm/health', label: 'Health & Biosecurity', blurb: 'Vaccination schedule, withdrawal locks and house biosecurity.' },
  { href: '/farm/sales', label: 'Farm Gate Sales', blurb: 'Egg, bird, spent-layer and by-product sales with COGS relief.' },
  { href: '/farm/expenses', label: 'Farm Expenses', blurb: 'Daily farm costs against the manager’s request limit.' },
  { href: '/farm/daily-report', label: 'Daily Report', blurb: 'The day on one page — generate, archive and share it as a PDF.' },
  { href: '/farm', label: 'Farm Hub', blurb: 'This overview — the day at a glance.' },
] as const;

function daysAgo(days: number): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
