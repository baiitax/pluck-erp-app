import type { Metadata } from 'next';

import { FarmHero, FarmStat, FarmSubnav } from '@/components/farm/FarmNav';
import { NewPenLogDrawer } from '@/components/farm/FarmActionDrawers';
import { approveDailyLogAction } from '@/actions/farm';
import DataTable, { type Column } from '@/components/ui/DataTable';
import Pill from '@/components/ui/Pill';
import ActionButton from '@/components/ui/ActionButton';
import { db } from '@/lib/db';
import { moneyNGN, toDecimal } from '@/lib/money';
import { requireFarmOrRedirect, sessionCan } from '@/lib/session';
import { resolveFarmScope } from '@/lib/farm-scope';

export const metadata: Metadata = { title: 'Daily Pen Logs' };

interface Row {
  id: string;
  logRef: string;
  date: string;
  batch: string;
  house: string;
  opening: number;
  mortality: number;
  culled: number;
  closing: number;
  feedKg: string;
  abnormal: boolean;
  writeOff: string;
  status: string;
}

export default async function DailyLogsPage() {
  const session = await requireFarmOrRedirect();
  const scope = await resolveFarmScope(session);
  const canCapture = sessionCan(session, 'farm.capture');
  const canApprove = sessionCan(session, 'farm.approve');

  const flocks = await db.flockBatch.findMany({
    where: scope.allSites ? {} : { farmSiteId: { in: scope.siteIds } },
    include: { poultryHouse: { select: { name: true, id: true } } },
    orderBy: { intakeDate: 'desc' },
  });
  const flockIds = flocks.map((f) => f.id);

  const logs = await db.dailyFlockLog.findMany({
    where: { flockBatchId: { in: flockIds } },
    include: { flockBatch: { select: { batchRef: true } }, poultryHouse: { select: { name: true } } },
    orderBy: { logDate: 'desc' },
    take: 200,
  });

  const rows: Row[] = logs.map((l) => ({
    id: l.id,
    logRef: l.logRef,
    date: l.logDate.toLocaleDateString('en-GB'),
    batch: l.flockBatch.batchRef,
    house: l.poultryHouse.name,
    opening: l.openingBirds,
    mortality: l.mortalityCount,
    culled: l.culledCount,
    closing: l.closingBirds,
    feedKg: toDecimal(l.feedConsumedKg).toFixed(3),
    abnormal: l.isAbnormalMortality,
    writeOff: moneyNGN(l.abnormalWriteOffNgn, { code: false }),
    status: String(l.status),
  }));

  const abnormalCount = logs.filter((l) => l.isAbnormalMortality).length;
  const pendingCount = logs.filter((l) => String(l.status) === 'PENDING').length;
  const totalMortality = logs.reduce((a, l) => a + l.mortalityCount, 0);

  const columns: Column<Row>[] = [
    { key: 'logRef', header: 'Ref', render: (r) => <span className="font-mono text-[11px] font-semibold">{r.logRef}</span>, sortValue: (r) => r.logRef },
    { key: 'date', header: 'Date', render: (r) => r.date },
    { key: 'batch', header: 'Batch', render: (r) => <span className="font-mono text-[11px]">{r.batch}</span> },
    { key: 'house', header: 'House', render: (r) => r.house },
    { key: 'opening', header: 'Opening', num: true, render: (r) => r.opening.toLocaleString() },
    { key: 'mortality', header: 'Mortality', num: true, render: (r) => r.mortality },
    { key: 'culled', header: 'Culled', num: true, render: (r) => r.culled },
    { key: 'closing', header: 'Closing', num: true, render: (r) => r.closing.toLocaleString() },
    { key: 'feedKg', header: 'Feed kg', num: true, render: (r) => r.feedKg },
    { key: 'status', header: 'Status', render: (r) => (r.abnormal ? <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-800">ABNORMAL</span> : <Pill status={r.status} />) },
    { key: 'writeOff', header: 'Write-off', num: true, render: (r) => r.writeOff },
  ];

  return (
    <div className="space-y-5 text-[#14200D]">
      <FarmHero
        title="Daily Pen Logs"
        subtitle="Closing birds = opening − mortality − culled, enforced in PostgreSQL. Mortality above ceil(opening × daily cap) is abnormal: the excess is written off to 5140 and escalated to the CFO."
        actions={canCapture ? <NewPenLogDrawer flocks={flocks.map((f) => ({ id: f.id, batchRef: f.batchRef, poultryHouseId: f.poultryHouse.id, currentLiveBirds: f.currentLiveBirds }))} /> : undefined}
      >
        <div className="border-t border-white/10 px-5 py-3 sm:px-6"><FarmSubnav current="/farm/daily-logs" /></div>
      </FarmHero>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <FarmStat label="Pen logs" value={String(logs.length)} sub="last 200" />
        <FarmStat label="Deaths recorded" value={totalMortality.toLocaleString()} />
        <FarmStat label="Abnormal events" value={String(abnormalCount)} sub="written off to 5140" tone={abnormalCount > 0 ? 'bad' : 'neutral'} />
        <FarmStat label="Awaiting approval" value={String(pendingCount)} tone={pendingCount > 0 ? 'warn' : 'neutral'} />
      </section>

      {canApprove && pendingCount > 0 && (
        <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
          <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h2 className="text-[13px] font-bold">Pending approval</h2></header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead><tr><th>Ref</th><th>Date</th><th>Batch</th><th className="text-right">Closing</th><th>Action</th></tr></thead>
              <tbody>
                {logs.filter((l) => String(l.status) === 'PENDING').map((l) => (
                  <tr key={l.id}>
                    <td className="font-mono text-[11px]">{l.logRef}</td>
                    <td>{l.logDate.toLocaleDateString('en-GB')}</td>
                    <td className="font-mono text-[11px]">{l.flockBatch.batchRef}</td>
                    <td className="cfo-num">{l.closingBirds.toLocaleString()}</td>
                    <td>
                      <ActionButton
                        action={approveDailyLogAction}
                        id={l.id}
                        selfCaptured={l.recordedById === session.userId}
                        label={`Approve pen log ${l.logRef}`}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0C8838] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#0A6B2C] disabled:opacity-60"
                        pendingLabel="Posting…"
                      >
                        Approve
                      </ActionButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} empty="No pen logs recorded for your site(s) yet." />
    </div>
  );
}
