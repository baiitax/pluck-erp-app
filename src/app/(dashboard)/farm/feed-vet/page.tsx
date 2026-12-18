import type { Metadata } from 'next';

import { FarmHero, FarmStat, FarmSubnav } from '@/components/farm/FarmNav';
import { NewInputTxDrawer, NewMillingRunDrawer } from '@/components/farm/FarmActionDrawers';
import { approveInputTxAction } from '@/actions/farm';
import DataTable, { type Column } from '@/components/ui/DataTable';
import Pill from '@/components/ui/Pill';
import ActionButton from '@/components/ui/ActionButton';
import { db } from '@/lib/db';
import { moneyNGN, toDecimal } from '@/lib/money';
import { requireFarmOrRedirect, sessionCan } from '@/lib/session';
import { resolveFarmScope } from '@/lib/farm-scope';
import { feedRunwayDays } from '@/services/poultry-engine';

export const metadata: Metadata = { title: 'Feed & Vet Store' };

interface Row {
  id: string;
  txRef: string;
  date: string;
  item: string;
  category: string;
  txType: string;
  qtyDelta: string;
  unitCost: string;
  totalCost: string;
  status: string;
}

export default async function FeedVetPage() {
  const session = await requireFarmOrRedirect();
  const scope = await resolveFarmScope(session);
  const canCapture = sessionCan(session, 'farm.capture');
  const canApprove = sessionCan(session, 'farm.approve');
  const siteWhere = scope.allSites ? {} : { farmSiteId: { in: scope.siteIds } };

  const [items, txs, consumption, millingRuns, sites] = await Promise.all([
    db.farmInputItem.findMany({ where: { ...siteWhere, isActive: true }, orderBy: [{ category: 'asc' }, { name: 'asc' }] }),
    db.farmInputTransaction.findMany({
      where: { item: siteWhere },
      include: { item: { select: { name: true, itemCode: true, category: true } } },
      orderBy: { txDate: 'desc' },
      take: 200,
    }),
    db.dailyFlockLog.aggregate({ _sum: { feedConsumedKg: true } }),
    // Feed milling runs for the caller's sites — the PENDING queue and the
    // REJECTED rows, whose reason the manager needs to see to fix and resubmit.
    db.feedMillingRun.findMany({
      where: { ...siteWhere, status: { in: ['PENDING', 'REJECTED'] } },
      include: {
        farmSite: { select: { siteCode: true } },
        outputItem: { select: { name: true } },
      },
      orderBy: { millingDate: 'desc' },
      take: 50,
    }),
    db.farmSite.findMany({
      where: scope.allSites ? { isActive: true } : { id: { in: scope.siteIds }, isActive: true },
      select: { id: true, siteCode: true, name: true },
      orderBy: { siteCode: 'asc' },
    }),
  ]);

  const rows: Row[] = txs.map((t) => ({
    id: t.id,
    txRef: t.txRef,
    date: t.txDate.toLocaleDateString('en-GB'),
    item: `${t.item.itemCode} — ${t.item.name}`,
    category: String(t.item.category).replaceAll('_', ' '),
    txType: String(t.txType).replaceAll('_', ' '),
    qtyDelta: toDecimal(t.qtyDelta).toFixed(3),
    unitCost: toDecimal(t.unitCostNgn).toFixed(4),
    totalCost: moneyNGN(t.totalCostNgn, { code: false }),
    status: String(t.status),
  }));

  const feedItems = items.filter((i) => i.category === 'FINISHED_FEED' || i.category === 'RAW_FEED_INGREDIENT');
  const feedOnHand = feedItems.reduce((a, i) => a.plus(toDecimal(i.currentQty)), toDecimal(0));
  const totalValue = items.reduce((a, i) => a.plus(toDecimal(i.carryingValueNgn)), toDecimal(0));
  const consumedKg = toDecimal(consumption._sum.feedConsumedKg ?? 0);
  const runway = feedRunwayDays(feedOnHand, consumedKg.gt(0) ? consumedKg.div(30) : 0);

  const columns: Column<Row>[] = [
    { key: 'txRef', header: 'Ref', render: (r) => <span className="font-mono text-[11px] font-semibold">{r.txRef}</span>, sortValue: (r) => r.txRef },
    { key: 'date', header: 'Date', render: (r) => r.date },
    { key: 'item', header: 'Item', render: (r) => r.item },
    { key: 'category', header: 'Category', render: (r) => <span className="cfo-pill cfo-pill-slate">{r.category}</span> },
    { key: 'txType', header: 'Movement', render: (r) => r.txType },
    { key: 'qty', header: 'Qty Δ', num: true, render: (r) => r.qtyDelta },
    { key: 'unitCost', header: 'Unit ₦', num: true, render: (r) => r.unitCost },
    { key: 'total', header: 'Total ₦', num: true, render: (r) => r.totalCost },
    { key: 'status', header: 'Status', render: (r) => <Pill status={r.status} /> },
  ];

  return (
    <div className="space-y-5 text-[#14200D]">
      <FarmHero
        title="Feed & Vet Store"
        subtitle="Feed, grain, vaccine, medication and packaging at moving-average cost. Feed issues credit 1440; veterinary issues credit 1450; both capitalise into 1550 while the flock is growing."
        actions={canCapture ? (
          <div className="flex flex-wrap items-center gap-2">
            <NewInputTxDrawer items={items.map((i) => ({ id: i.id, itemCode: i.itemCode, name: i.name, category: String(i.category), unitOfMeasure: i.unitOfMeasure }))} />
            <NewMillingRunDrawer
              sites={sites}
              items={items.map((i) => ({
                id: i.id, itemCode: i.itemCode, name: i.name, category: String(i.category),
                unitOfMeasure: i.unitOfMeasure, farmSiteId: i.farmSiteId, currentQty: String(i.currentQty),
              }))}
            />
          </div>
        ) : undefined}
      >
        <div className="border-t border-white/10 px-5 py-3 sm:px-6"><FarmSubnav current="/farm/feed-vet" /></div>
      </FarmHero>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <FarmStat label="Store items" value={String(items.length)} />
        <FarmStat label="Feed & grain on hand" value={`${feedOnHand.toFixed(0)} kg`} />
        <FarmStat label="Store carrying value" value={moneyNGN(totalValue, { code: false })} />
        <FarmStat label="Feed runway" value={runway === null ? '—' : `${runway} days`} sub={runway !== null && runway < 7 ? 'Below one week — reorder' : 'At current burn rate'} tone={runway !== null && runway < 7 ? 'warn' : 'neutral'} />
      </section>

      {/* Store items with AVCO */}
      <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
        <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h2 className="text-[13px] font-bold">Store items — moving-average cost</h2></header>
        {items.length === 0 ? <p className="px-4 py-6 text-[12.5px] text-[#5F6B57]">No farm input items registered.</p> : (
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead><tr><th>Code</th><th>Item</th><th>Category</th><th className="text-right">On hand</th><th className="text-right">AVCO ₦</th><th className="text-right">Carrying</th></tr></thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id}>
                    <td className="font-mono text-[11px]">{i.itemCode}</td>
                    <td>{i.name}</td>
                    <td className="text-[11.5px]">{String(i.category).replaceAll('_', ' ')}</td>
                    <td className="cfo-num">{toDecimal(i.currentQty).toFixed(3)} {i.unitOfMeasure}</td>
                    <td className="cfo-num">{toDecimal(i.movingAvgUnitCostNgn).toFixed(4)}</td>
                    <td className="cfo-num">{moneyNGN(i.carryingValueNgn, { code: false })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Feed milling runs — the queue with rejection reasons */}
      {millingRuns.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
          <header className="border-b border-[#DDE3DA] px-4 py-2.5">
            <h2 className="text-[13px] font-bold">Feed milling runs awaiting approval</h2>
          </header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead>
                <tr><th>Run</th><th>Site</th><th>Date</th><th className="text-right">In</th><th className="text-right">Out</th><th>Status</th><th>Reason</th></tr>
              </thead>
              <tbody>
                {millingRuns.map((r) => {
                  const rejected = String(r.status) === 'REJECTED';
                  // The reason is stored on the run's notes as `REJECTED: <reason>`.
                  const reason = rejected ? (r.notes ?? '').replace(/^REJECTED:\s*/i, '').split(' | ')[0] : '';
                  return (
                    <tr key={r.id}>
                      <td className="font-mono text-[11px] font-semibold">{r.runRef}</td>
                      <td>{r.farmSite.siteCode}</td>
                      <td>{r.millingDate.toLocaleDateString('en-GB')}</td>
                      <td className="cfo-num">{toDecimal(r.totalInputIngredientsKg).toFixed(0)} kg</td>
                      <td className="cfo-num">{toDecimal(r.outputFinishedFeedKg).toFixed(0)} kg → {r.outputItem.name}</td>
                      <td><Pill status={String(r.status)} /></td>
                      <td className="text-[11.5px] text-rose-700">{reason || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {canApprove && txs.some((t) => String(t.status) === 'PENDING') && (
        <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
          <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h2 className="text-[13px] font-bold">Pending approval</h2></header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead><tr><th>Ref</th><th>Date</th><th>Item</th><th className="text-right">Qty Δ</th><th className="text-right">Total ₦</th><th>Action</th></tr></thead>
              <tbody>
                {txs.filter((t) => String(t.status) === 'PENDING').map((t) => (
                  <tr key={t.id}>
                    <td className="font-mono text-[11px]">{t.txRef}</td>
                    <td>{t.txDate.toLocaleDateString('en-GB')}</td>
                    <td>{t.item.name}</td>
                    <td className="cfo-num">{toDecimal(t.qtyDelta).toFixed(3)}</td>
                    <td className="cfo-num">{moneyNGN(t.totalCostNgn, { code: false })}</td>
                    <td>
                      <ActionButton
                        action={approveInputTxAction}
                        id={t.id}
                        selfCaptured={t.createdById === session.userId}
                        label={`Approve input receipt ${t.txRef}`}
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

      <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} empty="No farm input transactions yet." />
    </div>
  );
}
