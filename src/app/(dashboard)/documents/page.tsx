import type { Metadata } from 'next';
import Link from 'next/link';
import { BsChevronRight, BsFileEarmarkText } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import EmptyState from '@/components/ui/EmptyState';
import PageHeader from '@/components/ui/PageHeader';
import Section from '@/components/ui/Section';
import { DOC_DEFINITIONS, type DocDefinition } from '@/lib/documents/registry';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Documents' };

/**
 * /documents — the share hub.
 *
 * Every shareable extract lives here, grouped by the work it belongs to. Each
 * card lists the records you can issue it for, so a document is two clicks away
 * instead of a URL you have to remember. Permission is checked per document on
 * the document route itself; this page only hides what you cannot open.
 */
export default async function DocumentsPage() {
  const session = await requirePermissionOrRedirect('po.read');

  const res = await runQuery(async () => {
    const [purchaseOrders, dispatches, stockPurchases, suppliers, productionDates, flocks, farmSales] = await Promise.all([
      db.purchaseOrder.findMany({ orderBy: { poDate: 'desc' }, take: 12, select: { id: true, poNumber: true, poDate: true, status: true, customer: { select: { buyerName: true } } } }),
      db.dispatch.findMany({ orderBy: { dispatchDate: 'desc' }, take: 12, select: { id: true, trackingRef: true, waybillNo: true, dispatchDate: true, status: true } }),
      db.stockPurchase.findMany({ orderBy: { purchaseDate: 'desc' }, take: 12, select: { id: true, stockRef: true, purchaseDate: true, status: true } }),
      db.supplier.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, take: 12, select: { id: true, name: true } }),
      db.dailyCleaningLog.groupBy({ by: ['productionDate'], orderBy: { productionDate: 'desc' }, take: 10 }),
      db.flockBatch.findMany({ orderBy: { intakeDate: 'desc' }, take: 12, select: { id: true, batchRef: true, flockType: true, status: true } }),
      db.farmSaleOrder.findMany({ orderBy: { saleDate: 'desc' }, take: 12, select: { id: true, saleRef: true, saleDate: true, buyerName: true } }),
    ]);
    return { purchaseOrders, dispatches, stockPurchases, suppliers, productionDates, flocks, farmSales };
  }, 'DocumentsHub');

  const visible = DOC_DEFINITIONS.filter((definition) => sessionCan(session, definition.permission));
  const groups = ['Purchase orders', 'Logistics', 'Production', 'Ledgers & reports', 'Poultry farm'] as const;

  function optionsFor(definition: DocDefinition): Array<{ id: string; label: string; hint: string }> {
    if (!res.ok) return [];
    switch (definition.idKind) {
      case 'po':
        return res.data.purchaseOrders.map((po) => ({ id: po.id, label: po.poNumber, hint: `${po.customer.buyerName} · ${po.poDate.toLocaleDateString('en-GB')} · ${po.status}` }));
      case 'dispatch':
        return res.data.dispatches.map((dispatch) => ({ id: dispatch.id, label: dispatch.waybillNo, hint: `${dispatch.trackingRef} · ${dispatch.dispatchDate.toLocaleDateString('en-GB')} · ${dispatch.status.replaceAll('_', ' ')}` }));
      case 'stockPurchase':
        return res.data.stockPurchases.map((purchase) => ({ id: purchase.id, label: purchase.stockRef, hint: `${purchase.purchaseDate.toLocaleDateString('en-GB')} · ${purchase.status}` }));
      case 'supplier':
        return definition.type === 'supplier-ledger'
          ? res.data.suppliers.map((supplier) => ({ id: supplier.id, label: supplier.name, hint: 'Advances & deliveries' }))
          : [{ id: 'all', label: 'Generate for all records', hint: 'Portfolio / ledger wide extract' }];
      case 'date':
        return res.data.productionDates.map((row) => ({ id: row.productionDate.toISOString().slice(0, 10), label: row.productionDate.toISOString().slice(0, 10), hint: 'Daily mass balance' }));
      case 'farm':
        if (definition.type === 'flock-batch-lifecycle') return res.data.flocks.map((f) => ({ id: f.id, label: f.batchRef, hint: `${f.flockType} · ${f.status.replaceAll('_', ' ')}` }));
        if (definition.type === 'farm-gate-invoice-waybill') return res.data.farmSales.map((s) => ({ id: s.id, label: s.saleRef, hint: `${s.buyerName} · ${s.saleDate.toLocaleDateString('en-GB')}` }));
        return [{ id: new Date().toISOString().slice(0, 7), label: 'Current month', hint: 'Poultry division financial pack' }];
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Documents"
        title="Shareable documents"
        description="Every extract prints straight to A4 and keeps a stable link you can send. Figures come from the ledger at the moment you open the page — there is no PDF snapshot that can go stale."
      />

      {!res.ok && <DataUnavailable message="Document index could not be loaded" detail={res.error} />}

      {res.ok && visible.length === 0 && (
        <EmptyState icon={<BsFileEarmarkText />} title="No documents for your role" description="Your permissions do not include any of the document sources yet." />
      )}

      {res.ok && groups.map((group) => {
        const members = visible.filter((definition) => definition.group === group);
        if (members.length === 0) return null;
        return (
          <div key={group} id={group.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-$/, '')}>
          <Section title={group} description="Open a record to issue the document.">
            <div className="grid gap-3 px-4 pb-4 sm:grid-cols-2 xl:grid-cols-2">
              {members.map((definition) => {
                const options = optionsFor(definition);
                return (
                  <div key={definition.type} className="rounded-xl border border-slate-200 bg-white p-3.5">
                    <p className="text-[12.5px] font-semibold text-slate-900">{definition.label}</p>
                    <p className="mt-0.5 text-[11.5px] leading-4 text-slate-500">{definition.blurb}</p>
                    <ul className="mt-2 divide-y divide-slate-100">
                      {options.length === 0 && <li className="py-1.5 text-[11.5px] text-slate-400">No records available yet.</li>}
                      {options.map((options_1) => (
                        <li key={options_1.id}>
                          <Link
                            href={`/documents/${definition.type}/${options_1.id}`}
                            className="group flex items-center justify-between gap-3 py-1.5 text-[11.5px] transition-colors duration-150 hover:text-[#0A6B2C]"
                          >
                            <span className="min-w-0">
                              <span className="num block truncate font-medium text-slate-800 group-hover:text-[#0A6B2C]">{options_1.label}</span>
                              <span className="block truncate text-[10.5px] text-slate-400">{options_1.hint}</span>
                            </span>
                            <BsChevronRight size={11} className="shrink-0 text-slate-300 group-hover:text-[#0C8838]" aria-hidden />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          </Section>
          </div>
        );
      })}
    </div>
  );
}
