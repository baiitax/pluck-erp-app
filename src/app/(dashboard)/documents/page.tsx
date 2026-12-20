import type { Metadata } from 'next';
import { BsFileEarmarkText } from 'react-icons/bs';

import DocumentsHub from '@/components/documents/DocumentsHub';
import DataUnavailable from '@/components/ui/DataUnavailable';
import EmptyState from '@/components/ui/EmptyState';
import PageHeader from '@/components/ui/PageHeader';
import { DOC_DEFINITIONS, type DocDefinition } from '@/lib/documents/registry';
import { hubGroupId, type HubDocument, type HubRecord } from '@/lib/documents/hub';
import { requireUserOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Documents' };

/**
 * /documents — the document studio.
 *
 * Every shareable extract lives here, grouped by the work it belongs to. The
 * page loads the records once on the server (permission-filtered) and hands
 * plain data to `DocumentsHub`, which does the searching, grouping and record
 * picking on the client — so filtering is instant and opening a document is
 * one click.
 *
 * A record row id is whatever `/documents/<type>/<id>` expects: a UUID for a
 * record-anchored document, `yyyy-mm-dd` for the daily production log, a
 * `yyyy-mm` for the farm-house pack.
 */
const RECORD_LIMIT = 60;

export default async function DocumentsPage() {
  // Any signed-in user may land here; the catalogue below is filtered to the
  // documents their role can actually open (and the document route re-checks
  // the same permission server-side). A role with no documents sees the empty
  // state, not a redirect.
  const session = await requireUserOrRedirect();

  const visible = DOC_DEFINITIONS.filter((definition) => sessionCan(session, definition.permission));

  // Only load the record sets some visible document needs — a role that cannot
  // open a waybill never queries dispatches.
  const needs = new Set(visible.map((definition) => definition.idKind));
  const canLoad = (kind: DocDefinition['idKind']) => needs.has(kind);

  const res = await runQuery(async () => {
    const [
      purchaseOrders, dispatches, stockPurchases, suppliers, productionDates,
      flocks, farmSales, monthKeys,
    ] = await Promise.all([
      canLoad('po')
        ? db.purchaseOrder.findMany({ orderBy: { poDate: 'desc' }, take: RECORD_LIMIT, select: { id: true, poNumber: true, poDate: true, status: true, customer: { select: { buyerName: true } } } })
        : Promise.resolve([]),
      canLoad('dispatch')
        ? db.dispatch.findMany({ orderBy: { dispatchDate: 'desc' }, take: RECORD_LIMIT, select: { id: true, trackingRef: true, waybillNo: true, dispatchDate: true, status: true } })
        : Promise.resolve([]),
      canLoad('stockPurchase')
        ? db.stockPurchase.findMany({ orderBy: { purchaseDate: 'desc' }, take: RECORD_LIMIT, select: { id: true, stockRef: true, purchaseDate: true, status: true } })
        : Promise.resolve([]),
      canLoad('supplier')
        ? db.supplier.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, take: RECORD_LIMIT, select: { id: true, name: true } })
        : Promise.resolve([]),
      canLoad('date')
        ? db.dailyCleaningLog.groupBy({ by: ['productionDate'], orderBy: { productionDate: 'desc' }, take: 30 })
        : Promise.resolve([]),
      canLoad('farm')
        ? db.flockBatch.findMany({ orderBy: { intakeDate: 'desc' }, take: RECORD_LIMIT, select: { id: true, batchRef: true, flockType: true, status: true } })
        : Promise.resolve([]),
      canLoad('farm')
        ? db.farmSaleOrder.findMany({ orderBy: { saleDate: 'desc' }, take: RECORD_LIMIT, select: { id: true, saleRef: true, saleDate: true, buyerName: true } })
        : Promise.resolve([]),
      canLoad('farm')
        ? db.farmDailyReport.findMany({ orderBy: { reportDate: 'desc' }, take: 24, select: { reportDate: true } })
        : Promise.resolve([]),
    ]);
    return { purchaseOrders, dispatches, stockPurchases, suppliers, productionDates, flocks, farmSales, monthKeys };
  }, 'DocumentsHub');

  function recordsFor(definition: DocDefinition): HubRecord[] {
    if (!res.ok) return [];
    switch (definition.idKind) {
      case 'po':
        return res.data.purchaseOrders.map((po) => ({
          id: po.id,
          label: po.poNumber,
          hint: `${po.customer.buyerName} · ${po.poDate.toLocaleDateString('en-GB')} · ${po.status}`,
        }));
      case 'dispatch':
        return res.data.dispatches.map((dispatch) => ({
          id: dispatch.id,
          label: dispatch.waybillNo,
          hint: `${dispatch.trackingRef} · ${dispatch.dispatchDate.toLocaleDateString('en-GB')} · ${dispatch.status.replaceAll('_', ' ')}`,
        }));
      case 'stockPurchase':
        return res.data.stockPurchases.map((purchase) => ({
          id: purchase.id,
          label: purchase.stockRef,
          hint: `${purchase.purchaseDate.toLocaleDateString('en-GB')} · ${purchase.status}`,
        }));
      case 'supplier':
        if (definition.type === 'supplier-ledger') {
          return res.data.suppliers.map((supplier) => ({ id: supplier.id, label: supplier.name, hint: 'Advances & deliveries' }));
        }
        return [{ id: 'all', label: 'Generate for all records', hint: 'Portfolio / ledger wide extract' }];
      case 'date':
        return res.data.productionDates.map((row) => ({
          id: row.productionDate.toISOString().slice(0, 10),
          label: row.productionDate.toISOString().slice(0, 10),
          hint: 'Daily mass balance',
        }));
      case 'farm': {
        if (definition.type === 'flock-batch-lifecycle') {
          return res.data.flocks.map((flock) => ({
            id: flock.id,
            label: flock.batchRef,
            hint: `${flock.flockType} · ${flock.status.replaceAll('_', ' ')}`,
          }));
        }
        if (definition.type === 'farm-gate-invoice-waybill') {
          return res.data.farmSales.map((sale) => ({
            id: sale.id,
            label: sale.saleRef,
            hint: `${sale.buyerName} · ${sale.saleDate.toLocaleDateString('en-GB')}`,
          }));
        }
        // Farm-house financial pack is keyed by yyyy-mm; list the recent months
        // that actually have a daily report on file.
        const months = [...new Set(res.data.monthKeys.map((row) => row.reportDate.toISOString().slice(0, 7)))];
        return (months.length > 0 ? months : [new Date().toISOString().slice(0, 7)]).map((month) => ({
          id: month,
          label: month,
          hint: 'Poultry division financial pack',
        }));
      }
    }
  }

  const hubDocuments: HubDocument[] = visible.map((definition) => {
    const records = recordsFor(definition);
    return {
      type: definition.type,
      label: definition.label,
      blurb: definition.blurb,
      group: definition.group,
      groupId: hubGroupId(definition.group),
      records,
      total: records.length,
    };
  });

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Documents"
        title="Shareable documents"
        description="Pick a document, pick the record, open it. Every extract prints straight to A4 on the corporate letterhead and keeps a stable link you can send. Figures come from the ledger at the moment you open the page — there is no PDF snapshot that can go stale."
      />

      {!res.ok && <DataUnavailable message="Document index could not be loaded" detail={res.error} />}

      {res.ok && hubDocuments.length === 0 && (
        <EmptyState
          icon={<BsFileEarmarkText />}
          title="No documents for your role"
          description="Your permissions do not include any of the document sources yet."
        />
      )}

      {res.ok && hubDocuments.length > 0 && <DocumentsHub documents={hubDocuments} />}
    </div>
  );
}
