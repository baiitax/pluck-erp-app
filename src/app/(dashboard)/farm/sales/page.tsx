import type { Metadata } from 'next';

import { FarmHero, FarmStat, FarmSubnav } from '@/components/farm/FarmNav';
import { NewFarmSaleDrawer } from '@/components/farm/FarmActionDrawers';
import { approveFarmSaleAction } from '@/actions/farm';
import DataTable, { type Column } from '@/components/ui/DataTable';
import Pill from '@/components/ui/Pill';
import PdfLink from '@/components/ui/PdfLink';
import ActionButton from '@/components/ui/ActionButton';
import { db } from '@/lib/db';
import { moneyNGN, toDecimal } from '@/lib/money';
import { requireFarmOrRedirect, sessionCan } from '@/lib/session';
import { resolveFarmScope } from '@/lib/farm-scope';
import { eggsToCrates } from '@/services/poultry-engine';

export const metadata: Metadata = { title: 'Farm Gate Sales' };

interface Row {
  id: string;
  saleRef: string;
  date: string;
  buyer: string;
  method: string;
  subtotal: string;
  discount: string;
  total: string;
  paid: string;
  paymentStatus: string;
  approvalStatus: string;
}

export default async function FarmSalesPage() {
  const session = await requireFarmOrRedirect();
  const scope = await resolveFarmScope(session);
  const canCapture = sessionCan(session, 'farm.capture');
  const canApprove = sessionCan(session, 'farm.approve');
  const siteWhere = scope.allSites ? {} : { farmSiteId: { in: scope.siteIds } };

  const [orders, sites, flocks, eggStocks] = await Promise.all([
    db.farmSaleOrder.findMany({ where: siteWhere, include: { lines: true }, orderBy: { saleDate: 'desc' }, take: 200 }),
    db.farmSite.findMany({ where: scope.allSites ? { isActive: true } : { id: { in: scope.siteIds } }, select: { id: true, siteCode: true, name: true } }),
    db.flockBatch.findMany({ where: siteWhere, select: { id: true, batchRef: true, farmSiteId: true } }),
    db.eggRoomStock.findMany({ where: siteWhere }),
  ]);

  const rows: Row[] = orders.map((o) => ({
    id: o.id,
    saleRef: o.saleRef,
    date: o.saleDate.toLocaleDateString('en-GB'),
    buyer: o.buyerName,
    method: String(o.paymentMethod).replaceAll('_', ' '),
    subtotal: moneyNGN(o.subtotalNgn, { code: false }),
    discount: moneyNGN(o.discountNgn, { code: false }),
    total: moneyNGN(o.totalAmountNgn, { code: false }),
    paid: moneyNGN(o.amountPaidNgn, { code: false }),
    paymentStatus: String(o.paymentStatus),
    approvalStatus: String(o.approvalStatus),
  }));

  const approved = orders.filter((o) => String(o.approvalStatus) === 'APPROVED');
  const totalApproved = approved.reduce((a, o) => a.plus(toDecimal(o.totalAmountNgn)), toDecimal(0));
  const pending = orders.filter((o) => String(o.approvalStatus) === 'PENDING').length;
  const totalEggsSold = orders.flatMap((o) => o.lines).filter((l) => String(l.lineType) === 'EGG_CRATES').reduce((a, l) => a + l.totalEggsSold, 0);

  const columns: Column<Row>[] = [
    { key: 'saleRef', header: 'Ref', render: (r) => <span className="font-mono text-[11px] font-semibold">{r.saleRef}</span>, sortValue: (r) => r.saleRef },
    { key: 'date', header: 'Date', render: (r) => r.date },
    { key: 'buyer', header: 'Buyer', render: (r) => r.buyer },
    { key: 'method', header: 'Payment', render: (r) => <span className="cfo-pill cfo-pill-slate">{r.method}</span> },
    { key: 'subtotal', header: 'Subtotal', num: true, render: (r) => r.subtotal },
    { key: 'discount', header: 'Discount', num: true, render: (r) => r.discount },
    { key: 'total', header: 'Total', num: true, render: (r) => r.total },
    { key: 'paid', header: 'Paid', num: true, render: (r) => r.paid },
    { key: 'approval', header: 'Approval', render: (r) => <Pill status={r.approvalStatus} /> },
    {
      key: 'doc',
      header: 'PDF',
      render: (r) => (
        <PdfLink href={`/api/pdf/report/farm-gate-invoice-waybill/${r.id}`} label={`Download the invoice & waybill for ${r.saleRef} as PDF`} />
      ),
    },
  ];

  return (
    <div className="space-y-5 text-[#14200D]">
      <FarmHero
        title="Farm Gate Sales"
        subtitle="Eggs, live and dressed birds, spent layers, manure and empty sacks. Approving a sale relieves the egg-room/bird inventory at COGS and posts the revenue and COGS journals."
        actions={canCapture ? <NewFarmSaleDrawer sites={sites} flocks={flocks} eggStock={eggStocks.map((s) => ({ farmSiteId: s.farmSiteId, eggGrade: String(s.eggGrade), availableEggs: s.availableEggs, movingAvgCostPerEggNgn: toDecimal(s.movingAvgCostPerEggNgn).toFixed(4) }))} /> : undefined}
      >
        <div className="border-t border-white/10 px-5 py-3 sm:px-6"><FarmSubnav current="/farm/sales" /></div>
      </FarmHero>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <FarmStat label="Approved sales" value={moneyNGN(totalApproved, { code: false })} sub={`${approved.length} orders`} tone="good" />
        <FarmStat label="Awaiting approval" value={String(pending)} tone={pending > 0 ? 'warn' : 'neutral'} />
        <FarmStat label="Eggs sold" value={`${totalEggsSold.toLocaleString()} eggs`} sub={eggsToCrates(totalEggsSold).label} />
        <FarmStat label="Total orders" value={String(orders.length)} />
      </section>

      {canApprove && orders.some((o) => String(o.approvalStatus) === 'PENDING') && (
        <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
          <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h2 className="text-[13px] font-bold">Pending approval</h2></header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead><tr><th>Ref</th><th>Date</th><th>Buyer</th><th className="text-right">Total ₦</th><th>Action</th></tr></thead>
              <tbody>
                {orders.filter((o) => String(o.approvalStatus) === 'PENDING').map((o) => (
                  <tr key={o.id}>
                    <td className="font-mono text-[11px]">{o.saleRef}</td>
                    <td>{o.saleDate.toLocaleDateString('en-GB')}</td>
                    <td>{o.buyerName}</td>
                    <td className="cfo-num">{moneyNGN(o.totalAmountNgn, { code: false })}</td>
                    <td>
                      <ActionButton
                        action={approveFarmSaleAction}
                        id={o.id}
                        selfCaptured={o.createdById === session.userId}
                        label={`Approve and post sale ${o.saleRef}`}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0C8838] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#0A6B2C] disabled:opacity-60"
                        pendingLabel="Posting…"
                      >
                        Approve &amp; post
                      </ActionButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} empty="No farm gate sales recorded yet." />
    </div>
  );
}
