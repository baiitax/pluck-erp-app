import type { Metadata } from 'next';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import ShipmentAnalyser, { type AnalyserDefaults } from '@/components/tools/ShipmentAnalyser';
import { db } from '@/lib/db';
import { runQuery } from '@/lib/data-result';
import { requirePermissionOrRedirect } from '@/lib/session';

export const metadata: Metadata = { title: 'Export Cost Calculator' };

const LEGACY_BAGS_PER_CONTAINER = '27';
const LEGACY_BAG_KG = '1000';

function iso(day: Date | null): string | null {
  return day ? day.toISOString().slice(0, 10) : null;
}

export default async function CostCalculatorPage() {
  await requirePermissionOrRedirect('reports.view');
  const today = new Date();
  const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));

  const res = await runQuery(async () => {
    const [products, fx, purchaseRows, saleRows, cleaningRows, wasteRows, wasteGenRows, costRows] = await Promise.all([
      db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true } }),
      db.fxRate.findFirst({ where: { effectiveDate: { lte: day } }, orderBy: { effectiveDate: 'desc' }, select: { rateNgnPerUsd: true, effectiveDate: true } }),
      // Latest approved purchase per product drives the buying-price default.
      db.$queryRawUnsafe<Array<{ product_id: string; unit_cost_ngn: string; purchase_date: Date | string }>>(
        `SELECT DISTINCT ON (sp.product_id) sp.product_id, sp.unit_cost_ngn::text AS unit_cost_ngn, sp.purchase_date
           FROM public.stock_purchases sp
          WHERE sp.status = 'APPROVED' AND sp.is_opening_stock = false AND sp.purchase_date <= $1::date
          ORDER BY sp.product_id, sp.purchase_date DESC`,
        day,
      ),
      // Latest approved sale in USD per product drives the export-price default.
      db.$queryRawUnsafe<Array<{ product_id: string; usd_per_ton: string; po_date: Date | string }>>(
        `SELECT DISTINCT ON (po.product_id)
                po.product_id,
                (po.total_amount / NULLIF(po.qty_kg, 0) * 1000)::text AS usd_per_ton,
                po.po_date
           FROM public.purchase_orders po
          WHERE po.currency = 'USD' AND po.status IN ('APPROVED','COMPLETED') AND po.po_date <= $1::date
          ORDER BY po.product_id, po.po_date DESC`,
        day,
      ),
      // Realised clean yield from approved cleaning runs.
      db.$queryRawUnsafe<Array<{ clean: string; raw: string; last_date: Date | string | null }>>(
        `SELECT COALESCE(SUM(clean_output_kg), 0)::text AS clean,
                COALESCE(SUM(raw_used_kg), 0)::text AS raw,
                MAX(production_date) AS last_date
           FROM public.daily_cleaning_logs
          WHERE status = 'APPROVED' AND production_date <= $1::date`,
        day,
      ),
      // Realised waste value per kg: what a kg of by-product actually fetched.
      db.$queryRawUnsafe<Array<{ amount: string; qty: string }>>(
        `SELECT COALESCE(SUM(total_amount_ngn), 0)::text AS amount, COALESCE(SUM(qty_kg), 0)::text AS qty
           FROM public.waste_sales
          WHERE sale_date <= $1::date`,
        day,
      ),
      // By-product GENERATED as a share of raw — the same measure the milling
      // dashboard calls "waste %" (sum of the eight by-product columns over raw
      // used). It is NOT the same thing as the kg SOLD above: selling 4,547 kg
      // of a 26,711 kg crop is a 2% sales rate, not a 2% recovery rate.
      db.$queryRawUnsafe<Array<{ waste: string }>>(
        `SELECT COALESCE(SUM(red_gum_kg + danger_kg + stone_gum_kg + tsaki_kg
                          + dust_kg + grade_3_kg + powder_kg + grade_2_special_kg), 0)::text AS waste
           FROM public.daily_cleaning_logs
          WHERE status = 'APPROVED' AND production_date <= $1::date`,
        day,
      ),
      // What the business actually pays per ton of raw gum, trailing 12 months.
      db.$queryRawUnsafe<Array<{ total_ngn: string; qty_kg: string; purchases: number; first_date: Date | string | null; last_date: Date | string | null }>>(
        `SELECT COALESCE(SUM(total_ngn), 0)::text AS total_ngn,
                COALESCE(SUM(qty_kg), 0)::text AS qty_kg,
                COUNT(*)::int AS purchases,
                MIN(purchase_date) AS first_date,
                MAX(purchase_date) AS last_date
           FROM public.stock_purchases
          WHERE status = 'APPROVED' AND is_opening_stock = false
            AND purchase_date BETWEEN $1::date - INTERVAL '365 days' AND $1::date`,
        day,
      ),
    ]);
    return { products, fx, purchaseRows, saleRows, cleaningRows, wasteRows, wasteGenRows, costRows };
  }, 'CostCalculator');

  if (!res.ok) {
    return (
      <div className="space-y-5">
        <PageHeader eyebrow="Decision tools" title="Export Cost Calculator" description="Price a shipment before the gum is bought." />
        <DataUnavailable message="Calculator reference data could not be loaded." detail={res.error} />
      </div>
    );
  }

  const purchaseBy = new Map(res.data.purchaseRows.map((r) => [r.product_id, r]));
  const saleBy = new Map(res.data.saleRows.map((r) => [r.product_id, r]));

  const perProduct: AnalyserDefaults['perProduct'] = {};
  for (const p of res.data.products) {
    const purchase = purchaseBy.get(p.id);
    const sale = saleBy.get(p.id);
    perProduct[p.legacyCode] = {
      lastBuyingPriceNgnPerTon: purchase ? (Number(purchase.unit_cost_ngn) * 1000).toFixed(2) : '0',
      exportPriceUsdPerTon: sale ? Number(sale.usd_per_ton).toFixed(2) : '0',
      buyingAsOf: purchase ? iso(new Date(purchase.purchase_date)) : null,
      exportAsOf: sale ? iso(new Date(sale.po_date)) : null,
    };
  }

  const cleaning = res.data.cleaningRows[0];
  const clean = Number(cleaning?.clean ?? '0');
  const raw = Number(cleaning?.raw ?? '0');
  const wasteAmount = Number(res.data.wasteRows[0]?.amount ?? '0');
  const wasteQty = Number(res.data.wasteRows[0]?.qty ?? '0');
  // By-products generated, not sold — see the query comment.
  const wasteGenerated = Number(res.data.wasteGenRows[0]?.waste ?? '0');

  // Weighted cost of every approved purchase in the trailing year: the one
  // figure that says what a ton of raw gum actually costs this business.
  const cost = res.data.costRows[0];
  const costQty = Number(cost?.qty_kg ?? '0');
  const costTotal = Number(cost?.total_ngn ?? '0');
  // total_ngn / qty_kg is the price of one kilogram; a ton is 1,000 of them.
  const familyAvg = costQty > 0 ? (Math.round((costTotal / costQty) * 1000 * 100) / 100).toFixed(2) : '0';

  const defaults: AnalyserDefaults = {
    products: res.data.products.map((p) => ({ id: p.id, code: p.legacyCode, name: p.name })),
    perProduct,
    fx: res.data.fx ? { rate: res.data.fx.rateNgnPerUsd.toString(), asOf: iso(res.data.fx.effectiveDate) ?? '' } : null,
    reference: {
      avgNgnPerTon: familyAvg,
      purchases: Number(cost?.purchases ?? 0),
      window: cost?.first_date && cost?.last_date
        ? `${iso(new Date(cost.first_date))} -> ${iso(new Date(cost.last_date))}`
        : 'no approved purchases in the last 12 months',
    },
    assumptions: {
      yieldPct: raw > 0 ? (Math.round((clean / raw) * 10000) / 100).toFixed(2) : '80.55',
      wastePct: raw > 0 ? (Math.round((wasteGenerated / raw) * 10000) / 100).toFixed(2) : '0',
      wasteNrvNgnPerKg: wasteQty > 0 ? (Math.round((wasteAmount / wasteQty) * 100) / 100).toFixed(2) : '432.87',
      bagsPerContainer: LEGACY_BAGS_PER_CONTAINER,
      bagKg: LEGACY_BAG_KG,
      yieldAsOf: cleaning?.last_date ? (iso(new Date(cleaning.last_date)) ?? '') : 'no approved runs',
    },
    generatedAt: day.toISOString().slice(0, 10),
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Decision tools"
        title="Export Cost Calculator"
        description="What is the most I can pay for gum and still make my target? Enter the export price and the buying price — the model prices the maximum safe buy price, the profit and the ROI live, on the same overhead card this desk has always used."
      />
      <ShipmentAnalyser defaults={defaults} />
    </div>
  );
}
