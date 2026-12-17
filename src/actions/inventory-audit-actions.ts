'use server';

/**
 * ============================================================================
 *  INVENTORY AUDIT TRAIL — Server Action for the expandable ledger drawer
 *  ---------------------------------------------------------------------------
 *  `getProductAuditTrailAction({ productId, season, year })`
 *
 *  Returns the five source-transaction tabs for one product over the selected
 *  period, each built from a single grouped SQL query:
 *
 *    a) Raw Purchases      stock_purchases (+ supplier name)
 *    b) Daily Cleaning     daily_cleaning_logs (yield % computed in Decimal)
 *    c) Inter-Grade        clean_product_transfers (from → to grade)
 *    d) Dispatches         dispatches (+ customer, truck, waybill, status)
 *    e) Waste Sales        waste_sales (+ buyer, grade, price, total)
 *
 *  Auth: any authenticated, non-flagged session (operational read).
 *  The payload is a plain DTO (`AuditDrawerPayload`) — Decimal values are
 *  serialised to exact strings before crossing the RSC boundary.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, pct, toDecimal } from '@/lib/money';
import { defaultYearFor, parseSeason, parseYear, resolvePeriod } from '@/lib/period';
import { requireActionSession } from '@/lib/session';
import type { AuditDrawerPayload, AuditDrawerTabRow } from '@/lib/serializers';
import { WASTE_GRADE_LABELS } from '@/lib/queries/control-center';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

function day(v: Date | string): string {
  if (v instanceof Date) return utcDay(v).toISOString().slice(0, 10);
  return v.slice(0, 10);
}

function ngn2(v: string | number | Decimal): string {
  return money(v).toFixed(2);
}

function kg3(v: string | number | Decimal): string {
  return toDecimal(v).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);
}

export interface AuditTrailActionInput {
  productId: string;
  season?: string;
  year?: string;
}

export interface AuditTrailActionResult {
  ok: boolean;
  error?: string;
  payload?: AuditDrawerPayload;
}

export async function getProductAuditTrailAction(input: AuditTrailActionInput): Promise<AuditTrailActionResult> {
  // The full product ledger trail (supplier names, costs, waste customers) is
  // master data — gate it on master.read instead of any authenticated session.
  await requireActionSession('master.read');

  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!input?.productId || !uuidRe.test(input.productId)) {
    return { ok: false, error: 'A valid product id is required.' };
  }

  const season = parseSeason(input.season);
  const year = parseYear(input.year, defaultYearFor(season));
  const period = resolvePeriod(season, year);
  const start = utcDay(period.start);
  const end = utcDay(period.end);

  try {
    const product = await db.product.findUnique({
      where: { id: input.productId },
      select: { id: true, legacyCode: true, name: true },
    });
    if (!product) return { ok: false, error: 'Product not found.' };

    const [purchases, cleaning, transfersOut, transfersIn, dispatches, wasteSales] = await Promise.all([
      db.$queryRawUnsafe<
        Array<{ purchase_date: Date; stock_ref: string; supplier: string | null; bags_count: number | null; qty_kg: string; unit_cost_ngn: string; total_ngn: string }>
      >(
        `SELECT sp.purchase_date, sp.stock_ref, s.name AS supplier, sp.bags_count,
                sp.qty_kg::text AS qty_kg, sp.unit_cost_ngn::text AS unit_cost_ngn,
                sp.total_ngn::text AS total_ngn
         FROM public.stock_purchases sp
         LEFT JOIN public.suppliers s ON s.id = sp.supplier_id
         WHERE sp.status = 'APPROVED' AND sp.product_id = $1::uuid
           AND sp.purchase_date >= $2::date AND sp.purchase_date < $3::date
         ORDER BY sp.purchase_date, sp.stock_ref`,
        product.id, start, end,
      ),
      db.$queryRawUnsafe<
        Array<{
          production_date: Date; log_ref: string; raw_used_kg: string; clean_output_kg: string;
          red_gum_kg: string; danger_kg: string; stone_gum_kg: string; tsaki_kg: string;
          dust_kg: string; grade_3_kg: string; powder_kg: string; grade_2_special_kg: string;
        }>
      >(
        `SELECT l.production_date, l.log_ref, l.raw_used_kg::text AS raw_used_kg,
                l.clean_output_kg::text AS clean_output_kg, l.red_gum_kg::text AS red_gum_kg,
                l.danger_kg::text AS danger_kg, l.stone_gum_kg::text AS stone_gum_kg,
                l.tsaki_kg::text AS tsaki_kg, l.dust_kg::text AS dust_kg,
                l.grade_3_kg::text AS grade_3_kg, l.powder_kg::text AS powder_kg,
                l.grade_2_special_kg::text AS grade_2_special_kg
         FROM public.daily_cleaning_logs l
         WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
           AND l.product_id = $1::uuid
           AND l.production_date >= $2::date AND l.production_date < $3::date
         ORDER BY l.production_date, l.log_ref`,
        product.id, start, end,
      ),
      db.$queryRawUnsafe<Array<{ transfer_date: Date; transfer_ref: string; from_code: string; to_code: string; qty_kg: string; reason: string | null }>>(
        `SELECT t.transfer_date, t.transfer_ref, fp.legacy_code AS from_code,
                tp.legacy_code AS to_code, t.qty_kg::text AS qty_kg, t.reason
         FROM public.clean_product_transfers t
         JOIN public.products fp ON fp.id = t.from_product_id
         JOIN public.products tp ON tp.id = t.to_product_id
         WHERE t.from_product_id = $1::uuid
           AND t.transfer_date >= $2::date AND t.transfer_date < $3::date
         ORDER BY t.transfer_date, t.transfer_ref`,
        product.id, start, end,
      ),
      db.$queryRawUnsafe<Array<{ transfer_date: Date; transfer_ref: string; from_code: string; to_code: string; qty_kg: string; reason: string | null }>>(
        `SELECT t.transfer_date, t.transfer_ref, fp.legacy_code AS from_code,
                tp.legacy_code AS to_code, t.qty_kg::text AS qty_kg, t.reason
         FROM public.clean_product_transfers t
         JOIN public.products fp ON fp.id = t.from_product_id
         JOIN public.products tp ON tp.id = t.to_product_id
         WHERE t.to_product_id = $1::uuid
           AND t.transfer_date >= $2::date AND t.transfer_date < $3::date
         ORDER BY t.transfer_date, t.transfer_ref`,
        product.id, start, end,
      ),
      db.$queryRawUnsafe<
        Array<{ dispatch_date: Date; tracking_ref: string; waybill_no: string; customer: string; truck_no: string; qty_kg: string; status: string }>
      >(
        `SELECT d.dispatch_date, d.tracking_ref, d.waybill_no,
                COALESCE(c.company_name, c.buyer_name) AS customer, d.truck_no,
                d.qty_kg::text AS qty_kg, d.status::text AS status
         FROM public.dispatches d
         JOIN public.customers c ON c.id = d.customer_id
         WHERE d.status <> 'CANCELLED' AND d.product_id = $1::uuid
           AND d.dispatch_date >= $2::date AND d.dispatch_date < $3::date
         ORDER BY d.dispatch_date, d.tracking_ref`,
        product.id, start, end,
      ),
      db.$queryRawUnsafe<
        Array<{ sale_date: Date; sales_ref: string; waste_grade: string; customer_name: string; qty_kg: string; unit_price_ngn: string; total_amount_ngn: string }>
      >(
        `SELECT w.sale_date, w.sales_ref, w.waste_grade::text AS waste_grade, w.customer_name,
                w.qty_kg::text AS qty_kg, w.unit_price_ngn::text AS unit_price_ngn,
                w.total_amount_ngn::text AS total_amount_ngn
         FROM public.waste_sales w
         WHERE w.product_id = $1::uuid
           AND w.sale_date >= $2::date AND w.sale_date < $3::date
         ORDER BY w.sale_date, w.sales_ref`,
        product.id, start, end,
      ),
    ]);

    // ---- a) Raw purchases ----
    const purchaseRows: AuditDrawerTabRow[] = purchases.map((r) => ({
      cells: [
        day(r.purchase_date),
        r.stock_ref,
        r.supplier ?? '—',
        r.bags_count?.toString() ?? '—',
        kg3(r.qty_kg),
        ngn2(r.unit_cost_ngn),
        ngn2(r.total_ngn),
      ],
      mono: false,
    }));

    // ---- b) Daily cleaning logs ----
    const cleaningRows: AuditDrawerTabRow[] = cleaning.map((r) => {
      const raw = toDecimal(r.raw_used_kg);
      const clean = toDecimal(r.clean_output_kg);
      const waste = toDecimal(r.red_gum_kg)
        .plus(r.danger_kg).plus(r.stone_gum_kg).plus(r.tsaki_kg)
        .plus(r.dust_kg).plus(r.grade_3_kg).plus(r.powder_kg).plus(r.grade_2_special_kg);
      return {
        cells: [
          day(r.production_date),
          r.log_ref,
          kg3(raw),
          kg3(clean),
          kg3(waste),
          pct(clean, raw, 2),
        ],
      };
    });

    // ---- c) Inter-grade transfers (out + in, chronological) ----
    const transferEvents = [
      ...transfersOut.map((t) => ({ ...t, direction: 'OUT' as const })),
      ...transfersIn.map((t) => ({ ...t, direction: 'IN' as const })),
    ].sort((a, b) => day(a.transfer_date).localeCompare(day(b.transfer_date)) || a.transfer_ref.localeCompare(b.transfer_ref));

    const transferRows: AuditDrawerTabRow[] = transferEvents.map((t) => ({
      cells: [
        day(t.transfer_date),
        t.transfer_ref,
        t.from_code,
        t.to_code,
        kg3(t.qty_kg),
        t.direction === 'OUT' ? 'Transfer out' : 'Transfer in',
      ],
      tone: t.direction === 'OUT' ? 'muted' : 'default',
    }));

    // ---- d) Dispatches ----
    const dispatchRows: AuditDrawerTabRow[] = dispatches.map((r) => ({
      cells: [
        day(r.dispatch_date),
        r.tracking_ref,
        r.waybill_no,
        r.customer,
        r.truck_no,
        kg3(r.qty_kg),
        r.status.replaceAll('_', ' '),
      ],
    }));

    // ---- e) Waste sales ----
    const wasteRows: AuditDrawerTabRow[] = wasteSales.map((r) => ({
      cells: [
        day(r.sale_date),
        r.sales_ref,
        WASTE_GRADE_LABELS[r.waste_grade] ?? r.waste_grade.replaceAll('_', ' '),
        r.customer_name,
        kg3(r.qty_kg),
        ngn2(r.unit_price_ngn),
        ngn2(r.total_amount_ngn),
      ],
    }));

    const payload: AuditDrawerPayload = {
      productId: product.id,
      productName: `${product.legacyCode} · ${product.name}`,
      tabs: [
        {
          id: 'purchases',
          label: 'Raw Purchases',
          columns: ['Date', 'Stock Ref', 'Supplier', 'Bags', 'KG', 'Unit Cost (₦)', 'Total (₦)'],
          rows: purchaseRows,
          emptyMessage: 'No approved raw purchases for this product in the period.',
        },
        {
          id: 'cleaning',
          label: 'Daily Cleaning Logs',
          columns: ['Date', 'Log Ref', 'Raw Used (KG)', 'Clean Out (KG)', 'Waste Out (KG)', 'Yield %'],
          rows: cleaningRows,
          emptyMessage: 'No approved cleaning runs for this product in the period.',
        },
        {
          id: 'transfers',
          label: 'Inter-Grade Transfers',
          columns: ['Date', 'Transfer Ref', 'From Grade', 'To Grade', 'KG', 'Direction'],
          rows: transferRows,
          emptyMessage: 'No inter-grade transfers involving this product in the period.',
        },
        {
          id: 'dispatches',
          label: 'Dispatches',
          columns: ['Date', 'Tracking Ref', 'Waybill', 'Customer', 'Truck', 'KG', 'Status'],
          rows: dispatchRows,
          emptyMessage: 'No dispatches of this product in the period.',
        },
        {
          id: 'wasteSales',
          label: 'Waste Sales',
          columns: ['Date', 'Sales Ref', 'Waste Grade', 'Buyer', 'KG', 'Price (₦/KG)', 'Total (₦)'],
          rows: wasteRows,
          emptyMessage: 'No by-product sales recorded for this product in the period.',
        },
      ],
    };

    return { ok: true, payload };
  } catch (err) {
    console.error('[getProductAuditTrailAction]', err instanceof Error ? err.message : err);
    return { ok: false, error: 'The audit trail could not be loaded. No figures are shown rather than misleading zeros.' };
  }
}
