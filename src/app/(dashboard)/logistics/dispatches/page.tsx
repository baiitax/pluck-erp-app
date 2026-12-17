import type { Metadata } from 'next';
import Link from 'next/link';
import { BsBoxSeam, BsClipboardCheck, BsTruck, BsCheckCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import KpiStatCard from '@/components/ui/KpiStatCard';
import PageHeader from '@/components/ui/PageHeader';
import DecisionForm from '@/components/forms/DecisionForm';
import DispatchMilestoneStepper from '@/components/logistics/DispatchMilestoneStepper';
import CreateDispatchDrawer from '@/components/logistics/CreateDispatchDrawer';
import RecordActions from '@/components/ui/RecordActions';
import LinkDispatchToPo from '@/components/logistics/LinkDispatchToPo';
import DocLink from '@/components/ui/DocLink';
import { toFormValues } from '@/lib/crud/spec';
import { createDispatchAction, updateDispatchStatusAction } from '@/actions/sales';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { Decimal, kgFormat, toDecimal } from '@/lib/money';
import { getDealBasis } from '@/lib/queries/sales-progress';

export const metadata: Metadata = { title: 'Dispatches' };

async function getPageData() {
  const [dispatches, products, customers, pos, counts, basis] = await Promise.all([
    db.dispatch.findMany({
      orderBy: [{ dispatchDate: 'desc' }, { createdAt: 'desc' }],
      take: 150,
      select: {
        id: true, trackingRef: true, dispatchDate: true, expectedArrivalDate: true, status: true, waybillNo: true, batchNo: true, containerNo: true, qtyKg: true, bagsCount: true, truckNo: true, driverName: true, driverPhone: true, agentName: true, agentPhone: true, escortName: true, escortPhone: true, notes: true,
        product: { select: { id: true, legacyCode: true, name: true } },
        customer: { select: { id: true, buyerName: true } },
        purchaseOrder: { select: { poNumber: true } },
      },
    }),
    db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true, grade: true } }),
    db.customer.findMany({ where: { isActive: true }, orderBy: { buyerName: 'asc' }, select: { id: true, buyerName: true } }),
    db.purchaseOrder.findMany({ where: { status: 'APPROVED' }, orderBy: { poDate: 'desc' }, select: { id: true, poNumber: true, customerId: true, productId: true, qtyKg: true } }),
    db.dispatch.groupBy({ by: ['status'], _count: { _all: true }, _sum: { qtyKg: true } }),
    getDealBasis().catch(() => null),
  ]);
  return { dispatches, products, customers, pos, counts, basis };
}

export default async function DispatchesPage({
  searchParams,
}: {
  searchParams: Promise<{ dispatch?: string }>;
}) {
  const session = await requirePermissionOrRedirect('dispatches.read');
  const canCapture = sessionCan(session, 'dispatches.capture');
  const res = await runQuery(getPageData, 'Dispatches');
  const today = new Date().toISOString().slice(0, 10);
  // A Control Center exception deep-links here with `?dispatch=<id>`.
  const focusDispatchId = (await searchParams).dispatch ?? null;

  const counts = res.ok ? res.data.counts : [];
  const countOf = (status: string) => counts.find((c) => c.status === status)?._count._all ?? 0;
  const kgOf = (status: string) => toDecimal(counts.find((c) => c.status === status)?._sum.qtyKg?.toString() ?? '0');
  // A CANCELLED waybill never leaves the warehouse, so it is excluded from
  // "Total dispatched" exactly as it is excluded from the inventory ledger
  // (inventory-engine.ts: `WHERE d.status <> 'CANCELLED'`) and from every
  // shipped percentage. Including it overstated the figure by 102,275 kg.
  const cancelledKg = kgOf('CANCELLED');
  const totalKg = counts
    .filter((c) => c.status !== 'CANCELLED')
    .reduce((a, c) => a.plus(toDecimal(c._sum.qtyKg?.toString() ?? '0')), new Decimal(0));
  const deliveredKg = kgOf('DELIVERED');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="Dispatches & Waybills"
        description="Outbound CLEAN stock movements to customers and ports. Dispatch reduces CLEAN, drives COGS at clean AVCO, and generates the printable A4 waybill."
        actions={
          canCapture && res.ok ? (
            <CreateDispatchDrawer
              action={createDispatchAction}
              products={res.data.products.map((p) => ({
                id: p.id,
                legacyCode: p.legacyCode,
                name: p.name,
                closingCleanKg: res.data.basis?.products[p.id]?.closingCleanKg,
              }))}
              customers={res.data.customers}
              pos={res.data.pos.map((p) => ({ id: p.id, poNumber: p.poNumber, customerId: p.customerId, productId: p.productId, qtyKg: p.qtyKg.toString() }))}
              today={today}
            />
          ) : undefined
        }
      />
      {!res.ok ? (
        <DataUnavailable message="Dispatches could not be loaded." detail={res.error} />
      ) : (
        <>
          {focusDispatchId && res.data.dispatches.some((d) => d.id === focusDispatchId) && (
            <div className="rounded-xl border border-cfo-blue/40 bg-cfo-blue-soft px-3 py-2 text-[11.5px] font-semibold text-cfo-ink">
              The dispatch flagged by the control exception is pinned to the top of the list.
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <KpiStatCard
              label="In transit"
              value={countOf('IN_TRANSIT').toLocaleString('en-GB')}
              sub={`${kgFormat(kgOf('IN_TRANSIT'))} on the road`}
              icon={<BsTruck size={16} />}
              tone={countOf('IN_TRANSIT') > 0 ? 'info' : 'neutral'}
              source="dispatches.status = IN_TRANSIT"
            />
            <KpiStatCard
              label="Offloaded, not delivered"
              value={countOf('OFFLOADED').toLocaleString('en-GB')}
              sub={`${kgFormat(kgOf('OFFLOADED'))} awaiting final confirmation`}
              icon={<BsBoxSeam size={16} />}
              tone={countOf('OFFLOADED') > 0 ? 'warning' : 'positive'}
              source="dispatches.status = OFFLOADED"
            />
            <KpiStatCard
              label="Delivered"
              value={countOf('DELIVERED').toLocaleString('en-GB')}
              sub={`${kgFormat(deliveredKg)} confirmed at destination`}
              icon={<BsCheckCircle size={16} />}
              tone="positive"
              source="dispatches.status = DELIVERED"
            />
            <KpiStatCard
              label="Total dispatched"
              value={kgFormat(totalKg)}
              sub={`${counts.filter((c) => c.status !== 'CANCELLED').reduce((a, c) => a + c._count._all, 0).toLocaleString('en-GB')} waybills shipped${countOf('CANCELLED') > 0 ? ` · ${countOf('CANCELLED')} cancelled (${kgFormat(cancelledKg)}) excluded` : ''}`}
              icon={<BsClipboardCheck size={16} />}
              tone="neutral"
              source="SUM(dispatches.qty_kg) WHERE status <> CANCELLED"
              exact={totalKg.toFixed(3)}
            />
          </div>

          <DataTable
            columns={[
              { key: 'ref', header: 'Tracking', render: (d) => <span className="font-mono text-[11px] font-semibold">{d.trackingRef}</span> },
              { key: 'date', header: 'Date', render: (d) => d.dispatchDate.toLocaleDateString('en-GB') },
              { key: 'waybill', header: 'Waybill', render: (d) => <Link href={`/logistics/dispatches/${d.id}/waybill`} target="_blank" className="font-mono text-[11px] font-semibold text-cfo-blue hover:underline">{d.waybillNo} ↗</Link> },
              { key: 'product', header: 'Product', render: (d) => `${d.product.legacyCode} · ${d.product.name}` },
              { key: 'customer', header: 'Customer', render: (d) => d.customer.buyerName },
              { key: 'po', header: 'PO', render: (d) => {
                if (d.purchaseOrder?.poNumber) return d.purchaseOrder.poNumber;
                if (!canCapture) return <span className="text-cfo-orange">unlinked</span>;
                // Only POs for the SAME CUSTOMER are offered — a link is evidence
                // only if the goods went to that buyer.
                const candidates = res.data.pos
                  .filter((po) => po.customerId === d.customer.id)
                  .map((po) => ({ id: po.id, label: `${po.poNumber} · ${po.qtyKg.toString()} kg` }));
                return (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10.5px] font-semibold text-cfo-orange">unlinked</span>
                    <LinkDispatchToPo dispatchId={d.id} trackingRef={d.trackingRef} candidates={candidates} />
                  </div>
                );
              } },
              { key: 'qty', header: 'Qty', num: true, render: (d) => <span className="font-semibold">{kgFormat(d.qtyKg)}</span> },
              { key: 'bags', header: 'Bags', num: true, render: (d) => d.bagsCount },
              { key: 'truck', header: 'Truck / driver', render: (d) => <>{d.truckNo}<span className="block text-[10.5px] text-cfo-muted">{d.driverName}</span></> },
              {
                key: 'milestone',
                header: 'Milestone',
                sortValue: (d) => (d.status === 'DELIVERED' ? 3 : d.status === 'OFFLOADED' ? 2 : d.status === 'IN_TRANSIT' ? 1 : 0),
                render: (d) => (
                  <DispatchMilestoneStepper
                    status={d.status}
                    dispatchDate={d.dispatchDate.toLocaleDateString('en-GB')}
                    expectedArrivalDate={d.expectedArrivalDate ? d.expectedArrivalDate.toLocaleDateString('en-GB') : null}
                  />
                ),
              },
              { key: 'actions', header: '', className: 'w-10', render: (d) => (
                <div className="flex items-center justify-end gap-0.5">
                  <DocLink href={`/documents/exit-permit/${d.id}`} label="Open exit permit" />
                  <DocLink href={`/documents/waybill/${d.id}`} label="Open waybill" />
                  <RecordActions
                    entity="dispatch"
                    id={d.id}
                    reference={d.trackingRef}
                    status={d.status}
                    values={toFormValues('dispatch', d)}
                  />
                </div>
              ) },
              { key: 'adv', header: '', render: (d) => {
                if (d.status === 'IN_TRANSIT') return <DecisionForm action={updateDispatchStatusAction} id={d.id} name="status" approveValue="OFFLOADED" approveLabel="Offloaded" />;
                if (d.status === 'OFFLOADED') return <DecisionForm action={updateDispatchStatusAction} id={d.id} name="status" approveValue="DELIVERED" approveLabel="Delivered" />;
                return null;
              } },
            ]}
            rows={
              focusDispatchId
                ? [...res.data.dispatches].sort((a, b) => (a.id === focusDispatchId ? -1 : b.id === focusDispatchId ? 1 : 0))
                : res.data.dispatches
            }
            rowKey={(d) => d.id}
            empty="No dispatches recorded."
          />

          <p className="px-1 text-[11px] leading-4 text-slate-500">
            Milestones follow <b className="font-mono text-[10.5px]">dispatches.status</b>: IN_TRANSIT → OFFLOADED → DELIVERED, dated from{' '}
            <b className="font-mono text-[10.5px]">dispatch_date</b> and <b className="font-mono text-[10.5px]">expected_arrival_date</b>. A cancelled
            waybill never leaves the warehouse and is excluded from every shipped percentage.
          </p>
        </>
      )}
    </div>
  );
}
