import type { Metadata } from 'next';

import { FarmHero, FarmStat, FarmSubnav } from '@/components/farm/FarmNav';
import { NewEggCollectionDrawer } from '@/components/farm/FarmActionDrawers';
import { approveEggCollectionAction } from '@/actions/farm';
import FormShell from '@/components/forms/FormShell';
import { Field, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import DataTable, { type Column } from '@/components/ui/DataTable';
import Pill from '@/components/ui/Pill';
import { db } from '@/lib/db';
import { moneyNGN, toDecimal } from '@/lib/money';
import { requireFarmOrRedirect, sessionCan } from '@/lib/session';
import { resolveFarmScope } from '@/lib/farm-scope';
import { eggsToCrates } from '@/services/poultry-engine';

export const metadata: Metadata = { title: 'Egg Collections' };

interface Row {
  id: string;
  ref: string;
  date: string;
  batch: string;
  openingHens: number;
  totalEggs: number;
  display: string;
  goodSalable: number;
  broken: number;
  henDayPct: string;
  unitCost: string;
  status: string;
}

export default async function EggsPage() {
  const session = await requireFarmOrRedirect();
  const scope = await resolveFarmScope(session);
  const canCapture = sessionCan(session, 'farm.capture');
  const canApprove = sessionCan(session, 'farm.approve');
  const siteWhere = scope.allSites ? {} : { farmSiteId: { in: scope.siteIds } };

  const [flocks, sites, collections, eggStocks] = await Promise.all([
    db.flockBatch.findMany({ where: scope.allSites ? {} : { farmSiteId: { in: scope.siteIds } }, select: { id: true, batchRef: true, farmSiteId: true, currentLiveBirds: true }, orderBy: { intakeDate: 'desc' } }),
    db.farmSite.findMany({ where: scope.allSites ? { isActive: true } : { id: { in: scope.siteIds } }, select: { id: true, siteCode: true, name: true } }),
    db.dailyEggCollection.findMany({ where: siteWhere, include: { flockBatch: { select: { batchRef: true } } }, orderBy: { collectionDate: 'desc' }, take: 200 }),
    db.eggRoomStock.findMany({ where: siteWhere, orderBy: [{ eggGrade: 'asc' }] }),
  ]);

  const rows: Row[] = collections.map((c) => ({
    id: c.id,
    ref: c.collectionRef,
    date: c.collectionDate.toLocaleDateString('en-GB'),
    batch: c.flockBatch.batchRef,
    openingHens: c.openingLiveHens,
    totalEggs: c.totalEggsCollected,
    display: eggsToCrates(c.totalEggsCollected).label,
    goodSalable: c.goodSalableEggs,
    broken: c.brokenSpoiledEggs,
    henDayPct: toDecimal(c.henDayProductionPct).toFixed(2),
    unitCost: toDecimal(c.unitCostPerEggNgn).toFixed(4),
    status: String(c.status),
  }));

  const totalEggs = collections.reduce((a, c) => a + c.totalEggsCollected, 0);
  const totalBroken = collections.reduce((a, c) => a + c.brokenSpoiledEggs, 0);
  const eggRoomEggs = eggStocks.reduce((a, s) => a + s.availableEggs, 0);
  const eggRoomValue = eggStocks.reduce((a, s) => a.plus(toDecimal(s.carryingValueNgn)), toDecimal(0));
  const cratesDisplay = eggsToCrates(totalEggs);

  const columns: Column<Row>[] = [
    { key: 'ref', header: 'Ref', render: (r) => <span className="font-mono text-[11px] font-semibold">{r.ref}</span>, sortValue: (r) => r.ref },
    { key: 'date', header: 'Date', render: (r) => r.date },
    { key: 'batch', header: 'Batch', render: (r) => <span className="font-mono text-[11px]">{r.batch}</span> },
    { key: 'hens', header: 'Hens', num: true, render: (r) => r.openingHens.toLocaleString() },
    { key: 'total', header: 'Total eggs', num: true, render: (r) => r.totalEggs.toLocaleString() },
    { key: 'display', header: 'Crates + loose', render: (r) => r.display },
    { key: 'good', header: 'Good salable', num: true, render: (r) => r.goodSalable.toLocaleString() },
    { key: 'broken', header: 'Broken', num: true, render: (r) => r.broken },
    { key: 'henDay', header: 'Hen-day %', num: true, render: (r) => `${r.henDayPct}%` },
    { key: 'unitCost', header: '₦/egg', num: true, render: (r) => r.unitCost },
    { key: 'status', header: 'Status', render: (r) => <Pill status={r.status} /> },
  ];

  return (
    <div className="space-y-5 text-[#14200D]">
      <FarmHero
        title="Egg Collections"
        subtitle="Eggs are canonical individuals; crates are a presentation of 30. The day’s laying cost transfers to the egg room across the good salable eggs at a moving-average cost (IAS 2)."
        actions={canCapture ? <NewEggCollectionDrawer flocks={flocks.map((f) => ({ id: f.id, batchRef: f.batchRef, farmSiteId: f.farmSiteId, currentLiveBirds: f.currentLiveBirds }))} sites={sites} /> : undefined}
      >
        <div className="border-t border-white/10 px-5 py-3 sm:px-6"><FarmSubnav current="/farm/eggs" /></div>
      </FarmHero>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <FarmStat label="Eggs collected" value={`${totalEggs.toLocaleString()} eggs`} sub={cratesDisplay.label} />
        <FarmStat label="Broken / spoiled" value={totalEggs > 0 ? `${((totalBroken / totalEggs) * 100).toFixed(2)}%` : '0.00%'} tone={totalBroken > 0 ? 'warn' : 'neutral'} />
        <FarmStat label="Egg room on hand" value={`${eggRoomEggs.toLocaleString()} eggs`} sub={eggsToCrates(eggRoomEggs).label} />
        <FarmStat label="Egg room value (IAS 2)" value={moneyNGN(eggRoomValue, { code: false })} />
      </section>

      {/* Egg room by grade */}
      {eggStocks.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
          <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h2 className="text-[13px] font-bold">Egg room stock by grade</h2></header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead><tr><th>Grade</th><th className="text-right">Eggs on hand</th><th>Crates + loose</th><th className="text-right">Moving avg ₦/egg</th><th className="text-right">Carrying value</th></tr></thead>
              <tbody>
                {eggStocks.map((s) => (
                  <tr key={s.id}>
                    <td>{String(s.eggGrade).replaceAll('_', ' ')}</td>
                    <td className="cfo-num">{s.availableEggs.toLocaleString()}</td>
                    <td>{eggsToCrates(s.availableEggs).label}</td>
                    <td className="cfo-num">{toDecimal(s.movingAvgCostPerEggNgn).toFixed(4)}</td>
                    <td className="cfo-num">{moneyNGN(s.carryingValueNgn, { code: false })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {canApprove && (
        <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
          <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h2 className="text-[13px] font-bold">Pending approval — transfer laying cost to egg room</h2></header>
          {collections.filter((c) => String(c.status) === 'PENDING').length === 0 ? (
            <p className="px-4 py-6 text-[12.5px] text-[#5F6B57]">No egg collections awaiting approval.</p>
          ) : (
            <div className="overflow-x-auto print:overflow-visible">
              <table className="cfo-table">
                <thead><tr><th>Ref</th><th>Date</th><th>Batch</th><th className="text-right">Good salable</th><th>Transfer cost</th><th>Action</th></tr></thead>
                <tbody>
                  {collections.filter((c) => String(c.status) === 'PENDING').map((c) => (
                    <tr key={c.id}>
                      <td className="font-mono text-[11px]">{c.collectionRef}</td>
                      <td>{c.collectionDate.toLocaleDateString('en-GB')}</td>
                      <td className="font-mono text-[11px]">{c.flockBatch.batchRef}</td>
                      <td className="cfo-num">{c.goodSalableEggs.toLocaleString()}</td>
                      <td>
                        <FormShell action={approveEggCollectionAction} className="flex flex-wrap items-end gap-2">
                          <input type="hidden" name="id" value={c.id} />
                          <Field label="Laying cost ₦"><TextInput name="dailyLayingCostNgn" type="number" min={0} step="0.01" defaultValue="0.00" className="w-28" /></Field>
                          {c.recordedById === session.userId && (
                            <Field label="Self-approval justification (director only)">
                              <TextInput name="selfApprovalReason" minLength={12} placeholder="Why no second approver" className="w-48" />
                            </Field>
                          )}
                          <SubmitButton>Approve &amp; transfer</SubmitButton>
                        </FormShell>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} empty="No egg collections recorded for your site(s) yet." />
    </div>
  );
}
