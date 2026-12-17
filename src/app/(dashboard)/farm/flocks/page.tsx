import type { Metadata } from 'next';

import { FarmHero, FarmStat, FarmSubnav } from '@/components/farm/FarmNav';
import { NewFlockDrawer } from '@/components/farm/FarmActionDrawers';
import FarmDocPreview from '@/components/farm/FarmDocPreview';
import DataTable, { type Column } from '@/components/ui/DataTable';
import Pill from '@/components/ui/Pill';
import { db } from '@/lib/db';
import { moneyNGN, toDecimal } from '@/lib/money';
import { sessionCan, requireFarmOrRedirect } from '@/lib/session';
import { resolveFarmScope, siteScopeWhere } from '@/lib/farm-scope';

export const metadata: Metadata = { title: 'Flock Batches' };

interface Row {
  id: string;
  batchRef: string;
  farmSite: string;
  house: string;
  flockType: string;
  breed: string;
  intakeDate: string;
  initial: number;
  live: number;
  carrying: string;
  status: string;
}

export default async function FlocksPage() {
  const session = await requireFarmOrRedirect();
  const scope = await resolveFarmScope(session);
  const siteWhere = siteScopeWhere(scope);
  const canCapture = sessionCan(session, 'farm.capture');

  const [flocks, sites, houses] = await Promise.all([
    db.flockBatch.findMany({ where: siteWhere, include: { farmSite: { select: { siteCode: true } }, poultryHouse: { select: { name: true } } }, orderBy: { intakeDate: 'desc' } }),
    db.farmSite.findMany({ where: scope.allSites ? { isActive: true } : { id: { in: scope.siteIds } }, select: { id: true, siteCode: true, name: true }, orderBy: { siteCode: 'asc' } }),
    db.poultryHouse.findMany({ where: scope.allSites ? { isActive: true } : { farmSiteId: { in: scope.siteIds }, isActive: true }, select: { id: true, name: true, houseCode: true, farmSiteId: true } }),
  ]);

  const rows: Row[] = flocks.map((f) => ({
    id: f.id,
    batchRef: f.batchRef,
    farmSite: f.farmSite.siteCode,
    house: f.poultryHouse.name,
    flockType: String(f.flockType),
    breed: f.breedName,
    intakeDate: f.intakeDate.toLocaleDateString('en-GB'),
    initial: f.initialBirdCount,
    live: f.currentLiveBirds,
    carrying: moneyNGN(f.carryingBiologicalValueNgn, { code: false }),
    status: String(f.status),
  }));

  const liveBirds = flocks.filter((f) => !['DEPLETED', 'REJECTED'].includes(String(f.status))).reduce((a, f) => a + f.currentLiveBirds, 0);
  const carrying = flocks.reduce((a, f) => a.plus(toDecimal(f.carryingBiologicalValueNgn)), toDecimal(0));
  const laying = flocks.filter((f) => String(f.status) === 'LAYING').length;
  const pending = flocks.filter((f) => String(f.status) === 'PENDING_APPROVAL').length;

  const columns: Column<Row>[] = [
    { key: 'batchRef', header: 'Batch', render: (r) => <span className="font-mono text-[11px] font-semibold">{r.batchRef}</span>, sortValue: (r) => r.batchRef },
    { key: 'site', header: 'Site', render: (r) => r.farmSite },
    { key: 'house', header: 'House', render: (r) => r.house },
    { key: 'type', header: 'Type', render: (r) => <span className="cfo-pill cfo-pill-slate">{r.flockType}</span> },
    { key: 'breed', header: 'Breed', render: (r) => r.breed },
    { key: 'intake', header: 'Intake', render: (r) => r.intakeDate },
    { key: 'initial', header: 'Initial', num: true, render: (r) => r.initial.toLocaleString() },
    { key: 'live', header: 'Live', num: true, render: (r) => r.live.toLocaleString() },
    { key: 'carrying', header: 'Carrying (IAS 41)', num: true, render: (r) => r.carrying },
    { key: 'status', header: 'Status', render: (r) => <Pill status={r.status} /> },
  ];

  return (
    <div className="space-y-5 text-[#14200D]">
      <FarmHero
        title="Flock Batches"
        subtitle="Every flock is an IAS 41 biological asset. Day-old chicks capitalise into 1550; a pullet flock is reclassified to 1560 at point of lay and amortized on its laying life."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {flocks[0] && (
              <FarmDocPreview
                type="flock-batch-lifecycle"
                id={flocks[0].id}
                can={sessionCan(session, 'farm.read')}
              />
            )}
            {canCapture && (
              <>
                {/* The day-old-chick intake headcount is captured HERE, on the
                    "New Flock Batch" form. The chip says so where the operator
                    lands, because "I missed where the numbers of intake chickens
                    are captured" is the question this page has to answer before
                    it is asked. */}
                <span className="rounded-full bg-[#00BC60]/15 px-2.5 py-1 text-[10.5px] font-bold text-white ring-1 ring-inset ring-[#00BC60]/40">
                  Intake birds + DOC cost → New Flock Batch
                </span>
                <NewFlockDrawer sites={sites} houses={houses} />
              </>
            )}
          </div>
        }
      >
        <div className="border-t border-white/10 px-5 py-3 sm:px-6"><FarmSubnav current="/farm/flocks" /></div>
      </FarmHero>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <FarmStat label="Live birds" value={liveBirds.toLocaleString()} tone="good" />
        <FarmStat label="Biological asset (IAS 41)" value={moneyNGN(carrying, { code: false })} />
        <FarmStat label="Laying flocks" value={String(laying)} />
        <FarmStat label="Awaiting capitalisation" value={String(pending)} tone={pending > 0 ? 'warn' : 'neutral'} />
      </section>

      <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} onRowClickHref={(r) => `/farm/flocks/${r.id}`} empty="No flocks recorded for your site(s) yet." />
    </div>
  );
}
