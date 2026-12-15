import type { Metadata } from 'next';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import CostCalculator from '@/components/forms/CostCalculator';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { getCostPool } from '@/lib/queries/finance';

export const metadata: Metadata = { title: 'Export Cost Calculator' };

export default async function CostCalculatorPage() {
  await requirePermissionOrRedirect('reports.view');
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const end = new Date(today.getTime() + 86_400_000);
  const res = await runQuery(async () => {
    const [templates, fx, pool, categories] = await Promise.all([
      db.productCostTemplate.findMany({
        where: { isActive: true, product: { isActive: true }, effectiveDate: { lte: today } },
        orderBy: [{ productId: 'asc' }, { effectiveDate: 'desc' }],
        select: { id: true, templateName: true, containerCount: true, tonnagePerContainer: true, currency: true, effectiveDate: true, cleaningCost: true, gradingCost: true, sackCost: true, innerBagCost: true, transportCost: true, supervisorCost: true, loadingCost: true, exportCharges: true, carriageInward: true, escortCost: true, miscellaneousCost: true, product: { select: { legacyCode: true, name: true } } },
      }),
      db.fxRate.findFirst({ where: { effectiveDate: { lte: today } }, orderBy: { effectiveDate: 'desc' }, select: { rateNgnPerUsd: true, effectiveDate: true } }),
      getCostPool(start, end),
      db.$queryRaw<Array<{ category: string; bucket: string; amount: string }>>`
        SELECT c.name AS category, e.cost_bucket::text AS bucket, SUM(e.amount_ngn)::text AS amount
        FROM public.expenses e JOIN public.expense_categories c ON c.id = e.category_id
        WHERE e.status IN ('APPROVED','PAID') AND e.expense_date >= ${start}::date AND e.expense_date < ${end}::date
        GROUP BY c.name, e.cost_bucket ORDER BY e.cost_bucket, c.name`,
    ]);
    return { templates, fx, pool, categories };
  }, 'CostCalculator');
  return <div className="space-y-5"><PageHeader eyebrow="Decision tools" title="Export Cost Calculator" description="Build a transparent shipment scenario from explicit material, handling, freight and finance assumptions." />
    {!res.ok ? <DataUnavailable message="Calculator reference data could not be loaded." detail={res.error} /> : <CostCalculator
      templates={res.data.templates.map(t => ({ id: t.id, label: `${t.product.legacyCode} · ${t.templateName}`, date: t.effectiveDate.toISOString().slice(0, 10), currency: t.currency, containers: String(t.containerCount), mt: t.tonnagePerContainer.toString(), costs: [ ['Cleaning', t.cleaningCost.toString()], ['Grading', t.gradingCost.toString()], ['Sack', t.sackCost.toString()], ['Inner bag', t.innerBagCost.toString()], ['Loading', t.loadingCost.toString()], ['Transport', t.transportCost.toString()], ['Carriage inward', t.carriageInward.toString()], ['Supervisor', t.supervisorCost.toString()], ['Export charges', t.exportCharges.toString()], ['Escort', t.escortCost.toString()], ['Miscellaneous', t.miscellaneousCost.toString()] ] }))}
      fx={res.data.fx ? { rate: res.data.fx.rateNgnPerUsd.toString(), date: res.data.fx.effectiveDate.toISOString().slice(0, 10) } : null}
      reference={{ start: start.toISOString().slice(0, 10), end: today.toISOString().slice(0, 10), factoryPool: res.data.pool.poolNgn.toFixed(2), outputKg: res.data.pool.periodCleanOutputKg.toFixed(3), rate: res.data.pool.periodCleanOutputKg.gt(0) ? res.data.pool.perKg.toFixed(4) : null, categories: res.data.categories }}
    />}
  </div>;
}
