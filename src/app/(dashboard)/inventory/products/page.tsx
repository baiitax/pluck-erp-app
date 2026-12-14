import type { Metadata } from 'next';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Products & Pricing' };

export default async function ProductsPage() {
  await requirePermissionOrRedirect('master.read');

  const res = await runQuery(async () => {
    const products = await db.product.findMany({
      orderBy: { legacyCode: 'asc' },
      select: {
        id: true, legacyCode: true, grade: true, name: true, description: true, isActive: true, defaultWasteNrvPerKg: true,
        cleanPrices: { orderBy: { effectiveDate: 'desc' }, take: 1, select: { currency: true, pricePerKg: true, effectiveDate: true, sourceNote: true } },
        costTemplates: { where: { isActive: true }, orderBy: { effectiveDate: 'desc' }, take: 1, select: { templateName: true, containerCount: true, tonnagePerContainer: true, currency: true } },
        _count: { select: { stockPurchases: true, purchaseOrders: true, dispatches: true } },
      },
    });
    return products;
  }, 'Products');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Milling & Warehouse"
        title="Products, Grades & Pricing"
        description="Grade master: GR-I, GR-II, GR-II Special and PP. Latest clean price and active cost template are shown per product; waste NRV feeds the IAS 2 by-product credit."
      />
      {!res.ok ? (
        <DataUnavailable message="Product master could not be loaded." detail={res.error} />
      ) : (
        <DataTable
          columns={[
            { key: 'code', header: 'Legacy code', render: (p) => <span className="font-mono text-[11px] font-semibold">{p.legacyCode}</span> },
            { key: 'name', header: 'Product', render: (p) => <>{p.name}{p.description && <span className="block text-[11px] text-cfo-muted">{p.description}</span>}</> },
            { key: 'grade', header: 'Grade', render: (p) => <Pill status={p.grade} /> },
            { key: 'nrv', header: 'Waste NRV / kg', num: true, render: (p) => moneyNGN(p.defaultWasteNrvPerKg) },
            { key: 'price', header: 'Latest clean price', num: true, render: (p) => {
              const c = p.cleanPrices[0];
              if (!c) return <span className="text-cfo-muted">—</span>;
              return <span>{c.currency === 'USD' ? `USD ${c.pricePerKg.toFixed(2)}` : moneyNGN(c.pricePerKg)}<span className="block text-[10px] text-cfo-muted">per kg · {c.effectiveDate.toLocaleDateString('en-GB')}</span></span>;
            } },
            { key: 'template', header: 'Cost template', render: (p) => p.costTemplates[0] ? <span className="text-[11.5px]">{p.costTemplates[0].templateName}<span className="block text-[10.5px] text-cfo-muted">{p.costTemplates[0].containerCount} × {p.costTemplates[0].tonnagePerContainer.toFixed(1)} MT</span></span> : <span className="text-cfo-muted">—</span> },
            { key: 'activity', header: 'Activity', render: (p) => <span className="text-[11px] text-cfo-muted">{p._count.stockPurchases} buys · {p._count.purchaseOrders} POs · {p._count.dispatches} dispatches</span> },
            { key: 'status', header: 'Status', render: (p) => <Pill status={p.isActive ? 'ACTIVE' : 'CLOSED'} /> },
          ]}
          rows={res.data}
          rowKey={(p) => p.id}
        />
      )}
    </div>
  );
}
