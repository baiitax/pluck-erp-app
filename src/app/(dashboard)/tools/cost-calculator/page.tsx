import type { Metadata } from 'next';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import CostCalculator from '@/components/forms/CostCalculator';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { getCostPool } from '@/lib/queries/finance';
import { resolvePeriod } from '@/lib/period';

export const metadata: Metadata = { title: 'Export Cost Calculator' };

export default async function CostCalculatorPage() {
  await requirePermissionOrRedirect('reports.view');

  const res = await runQuery(async () => {
    const period = resolvePeriod('FULL_YEAR', new Date().getUTCFullYear());
    const [templates, products, fx, pool] = await Promise.all([
      db.productCostTemplate.findMany({
        where: { isActive: true },
        orderBy: [{ productId: 'asc' }, { effectiveDate: 'desc' }],
        select: {
          id: true, templateName: true, containerCount: true, tonnagePerContainer: true, currency: true,
          cleaningCost: true, gradingCost: true, sackCost: true, innerBagCost: true, transportCost: true, supervisorCost: true,
          loadingCost: true, exportCharges: true, carriageInward: true, escortCost: true, miscellaneousCost: true,
          product: { select: { id: true, legacyCode: true, name: true } },
        },
      }),
      db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true } }),
      db.fxRate.findFirst({ orderBy: { effectiveDate: 'desc' }, select: { rateNgnPerUsd: true } }),
      getCostPool(period.start, period.end),
    ]);
    return { templates, products, fx, pool };
  }, 'CostCalculator');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Decision Tools"
        title="Export Container & Unit Cost Simulator"
        description="Model a container shipment end to end: raw AVCO, conversion cost, by-product NRV credit, export logistics and finance cost. The simulator solves for the breakeven FOB USD/MT and the margin at a target price."
      />
      {!res.ok ? (
        <DataUnavailable message="Cost templates and rates could not be loaded." detail={res.error} />
      ) : (
        <CostCalculator
          templates={res.data.templates.map((t) => ({
            id: t.id,
            label: `${t.product.legacyCode} · ${t.templateName} (${t.containerCount} × ${Number(t.tonnagePerContainer).toFixed(1)} MT)`,
            productId: t.product.id,
            containerCount: t.containerCount,
            tonnagePerContainer: Number(t.tonnagePerContainer.toString()),
            cleaningCost: Number(t.cleaningCost.toString()),
            gradingCost: Number(t.gradingCost.toString()),
            sackCost: Number(t.sackCost.toString()),
            innerBagCost: Number(t.innerBagCost.toString()),
            transportCost: Number(t.transportCost.toString()),
            supervisorCost: Number(t.supervisorCost.toString()),
            loadingCost: Number(t.loadingCost.toString()),
            exportCharges: Number(t.exportCharges.toString()),
            carriageInward: Number(t.carriageInward.toString()),
            escortCost: Number(t.escortCost.toString()),
            miscellaneousCost: Number(t.miscellaneousCost.toString()),
          }))}
          products={res.data.products}
          closingFx={Number(res.data.fx?.rateNgnPerUsd.toString() ?? '0')}
          conversionCostPerKg={Number(res.data.pool.perKg.toString())}
        />
      )}
    </div>
  );
}
