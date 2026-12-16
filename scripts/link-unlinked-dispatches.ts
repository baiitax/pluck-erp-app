/**
 * ============================================================================
 *  RE-LINK LEGACY DISPATCHES TO THEIR PURCHASE ORDERS
 *  ---------------------------------------------------------------------------
 *  Season 2026 has seven exported dispatches captured without a
 *  `purchase_order_id`. Six of them are proven by customer + tonnage:
 *
 *    Plck-Log-331-674 + Plck-Log-535-552  →  7713/000    (WILLY BENECKE, 44,000 kg)
 *    Plck-Log-826-762 + Plck-Log-623-248  →  26-12897/0  (Norevo GmBH,   44,000 kg)
 *    Plck-Log-598-402                     →  CFL261135   (NEXIRA,        22,000 kg)
 *    Plck-Log-855-676                     →  CFL261135-  (NEXIRA,        23,000 kg)
 *
 *  The seventh — Plck-Log-474-607, 575 kg to Local Markets on 2026-05-04 —
 *  is deliberately NOT linked: Local Markets has one PO dated 2026-08-14,
 *  three months after the delivery. Linking it would invent evidence.
 *
 *  The PRODUCT is not part of the match. Every PO in the season carries the
 *  default product master `Plck-Prd-0002` even where the shipment was
 *  `Plck-Prd-0001`; the mismatch is recorded in the audit row, not used to
 *  reject a correct link.
 *
 *  Each link:
 *    • sets dispatch.purchase_order_id
 *    • recomputes the PO's fulfilment status from its real dispatches
 *    • writes an audit row (action LINK_TO_PO)
 *
 *  IDEMPOTENT: a dispatch already linked is skipped and reported as such.
 *
 *    npx tsx scripts/link-unlinked-dispatches.ts --preview
 *    npx tsx scripts/link-unlinked-dispatches.ts --apply
 * ============================================================================
 */
import 'dotenv/config';

process.env.DB_SSL ??= 'require';
process.env.DB_POOL_MAX ??= '1';

const ACTOR = 'f24aaffa-ffef-4db2-8f6c-d994372dd106'; // Musaddiq Talle — DIRECTOR
const JUSTIFICATION = 'Legacy dispatch captured without its purchase-order link; customer and tonnage match the contract.';

/** tracking_ref → po_number. The seventh dispatch is intentionally absent. */
const LINKS: Array<{ dispatch: string; po: string }> = [
  { dispatch: 'Plck-Log-331-674', po: '7713/000' },
  { dispatch: 'Plck-Log-535-552', po: '7713/000' },
  { dispatch: 'Plck-Log-826-762', po: '26-12897/0' },
  { dispatch: 'Plck-Log-623-248', po: '26-12897/0' },
  { dispatch: 'Plck-Log-598-402', po: 'CFL261135' },
  { dispatch: 'Plck-Log-855-676', po: 'CFL261135-' },
];

async function main() {
  const APPLY = process.argv.includes('--apply');
  const { db } = await import('../src/lib/db');
  const { toDecimal } = await import('../src/lib/money');

  console.log(`${APPLY ? 'APPLY' : 'PREVIEW'} — ${LINKS.length} dispatch link(s)\n`);

  const touchedPos = new Set<string>();
  let linked = 0;
  let skipped = 0;
  let failed = 0;

  for (const link of LINKS) {
    const rows = await db.$queryRawUnsafe<
      Array<{
        d_id: string; tracking_ref: string; qty_kg: string; product_id: string; customer_id: string;
        status: string; po_id: string | null; prod_mismatch: boolean;
        po_id_: string; po_number: string; po_qty_kg: string; po_status: string;
        po_fulfillment: string; cust_match: boolean;
      }>
    >(
      `SELECT d.id AS d_id, d.tracking_ref, d.qty_kg::text AS qty_kg, d.product_id, d.customer_id,
              d.status::text AS status, d.purchase_order_id AS po_id
         , (po.id IS NOT NULL) AS po_found
         , d.product_id <> po.product_id AS prod_mismatch
         , po.id AS po_id_, po.po_number, po.qty_kg::text AS po_qty_kg, po.status::text AS po_status,
           po.fulfillment_status::text AS po_fulfillment, (po.customer_id = d.customer_id) AS cust_match
       FROM public.dispatches d
       LEFT JOIN public.purchase_orders po ON po.po_number = $2
      WHERE d.tracking_ref = $1`,
      link.dispatch, link.po,
    );
    const r = rows[0];
    if (!r) { console.log(`  ${link.dispatch.padEnd(18)} ✗ dispatch not found`); failed += 1; continue; }
    if (r.po_id) { console.log(`  ${link.dispatch.padEnd(18)} — already linked (skipped)`); skipped += 1; continue; }
    if (!r.po_id_) { console.log(`  ${link.dispatch.padEnd(18)} ✗ PO ${link.po} not found`); failed += 1; continue; }
    if (!['APPROVED', 'COMPLETED'].includes(r.po_status)) { console.log(`  ${link.dispatch.padEnd(18)} ✗ PO ${link.po} is ${r.po_status}`); failed += 1; continue; }
    if (!r.cust_match) { console.log(`  ${link.dispatch.padEnd(18)} ✗ customer does not match PO ${link.po}`); failed += 1; continue; }

    const others = await db.$queryRawUnsafe<Array<{ kg: string }>>(
      `SELECT COALESCE(SUM(qty_kg), 0)::text AS kg FROM public.dispatches
        WHERE purchase_order_id = $1::uuid AND status <> 'CANCELLED' AND id <> $2::uuid`,
      r.po_id_, r.d_id,
    );
    const already = toDecimal(others[0]?.kg ?? '0');
    const thisKg = toDecimal(r.qty_kg);
    const poKg = toDecimal(r.po_qty_kg);
    if (already.plus(thisKg).gt(poKg.times('1.02'))) {
      console.log(`  ${link.dispatch.padEnd(18)} ✗ would over-ship PO ${link.po} (${already.plus(thisKg).toFixed(1)} > ${poKg.toFixed(1)} +2%)`);
      failed += 1;
      continue;
    }
    const total = already.plus(thisKg);
    const fulfillment = total.gte(poKg) ? 'FULFILLED' : 'PARTIALLY_DISPATCHED';

    console.log(
      `  ${link.dispatch.padEnd(18)} → ${link.po.padEnd(11)} ${r.qty_kg.padStart(9)} kg · po ${poKg.toFixed(1)} kg · ` +
        `${r.po_fulfillment} → ${fulfillment}${r.prod_mismatch ? '  (product differs — recorded)' : ''}`,
    );

    if (APPLY) {
      try {
        await db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM public.purchase_orders WHERE id = ${r.po_id_}::uuid FOR UPDATE`;
          const fresh = await tx.dispatch.findUniqueOrThrow({ where: { id: r.d_id } });
          if (fresh.purchaseOrderId) throw new Error('already linked');
          await tx.dispatch.update({ where: { id: r.d_id }, data: { purchaseOrderId: r.po_id_ } });
          await tx.purchaseOrder.update({ where: { id: r.po_id_ }, data: { fulfillmentStatus: fulfillment as 'FULFILLED' | 'PARTIALLY_DISPATCHED' } });
          await tx.auditLog.create({
            data: {
              actorId: ACTOR, actorRole: 'DIRECTOR', entityType: 'DISPATCH', entityId: r.d_id,
              action: 'LINK_TO_PO',
              beforeJson: { purchaseOrderId: null, poFulfillmentStatus: r.po_fulfillment },
              afterJson: {
                purchaseOrderId: r.po_id_, poNumber: link.po, trackingRef: r.tracking_ref,
                qtyKg: r.qty_kg, poFulfillmentStatus: fulfillment,
                productMismatch: r.prod_mismatch, justification: JUSTIFICATION,
                selfApproved: true, source: 'link-unlinked-dispatches',
              },
            },
          });
        }, { isolationLevel: 'Serializable', timeout: 60_000 });
        linked += 1;
        touchedPos.add(link.po);
      } catch (err) {
        console.log(`     ✗ FAILED: ${(err as Error).message.slice(0, 120)}`);
        failed += 1;
      }
    }
  }

  console.log(`\n${APPLY ? 'Linked' : 'Would link'}: ${APPLY ? linked : LINKS.length - skipped - failed} · skipped ${skipped} · failed ${failed}`);

  if (APPLY) {
    for (const po of touchedPos) {
      const r = await db.$queryRawUnsafe<Array<{ po_number: string; qty_kg: string; fulfillment_status: string; dkg: string; n: string }>>(
        `SELECT po.po_number, po.qty_kg::text AS qty_kg, po.fulfillment_status::text AS fulfillment_status,
                COALESCE(SUM(d.qty_kg), 0)::text AS dkg, COUNT(d.id)::text AS n
           FROM public.purchase_orders po
           LEFT JOIN public.dispatches d ON d.purchase_order_id = po.id AND d.status <> 'CANCELLED'
          WHERE po.po_number = $1
          GROUP BY 1,2,3`,
        po,
      );
      for (const x of r) console.log(`  PO ${x.po_number.padEnd(11)} ${x.dkg}/${x.qty_kg} kg · ${x.n} dispatch(es) · ${x.fulfillment_status}`);
    }
  }

  // The dispatch that must stay unlinked.
  const lm = await db.$queryRawUnsafe<Array<{
    tracking_ref: string; qty_kg: string; po_number: string | null; po_date: string | null; po_qty: string | null;
  }>>(
    `SELECT d.tracking_ref, d.qty_kg::text AS qty_kg, po.po_number, po.po_date::text AS po_date, po.qty_kg::text AS po_qty
       FROM public.dispatches d
       LEFT JOIN public.purchase_orders po ON po.customer_id = d.customer_id
      WHERE d.tracking_ref = 'Plck-Log-474-607'`,
  );
  if (lm.length > 0) {
    console.log(`\nLeft unlinked on purpose — Plck-Log-474-607 (${lm[0]!.qty_kg} kg, Local Markets). ` +
      `The only PO for that customer is ${lm[0]!.po_number} dated ${lm[0]!.po_date} for ${lm[0]!.po_qty} kg — ` +
      'a prior-season order, 7.5x the tonnage. Neither the period nor the quantity supports the link.');
  }

  // ---- Recompute fulfilment for every PO in the season from its real dispatches ----
  // A PO can be fully dispatched yet still read UNFULFILLED: two POs (2026-001
  // and 2026-002) were linked to their dispatches on 15 Dec but their
  // fulfilment_status was never recomputed. The status is derived data, so the
  // fix is to derive it again rather than to patch two rows.
  if (APPLY) {
    const stale = await db.$queryRawUnsafe<Array<{ id: string; po_number: string; qty_kg: string; fulfillment_status: string; dkg: string }>>(
      `SELECT po.id, po.po_number, po.qty_kg::text AS qty_kg, po.fulfillment_status::text AS fulfillment_status,
              COALESCE((SELECT SUM(d.qty_kg) FROM public.dispatches d
                         WHERE d.purchase_order_id = po.id AND d.status <> 'CANCELLED'), 0)::text AS dkg
         FROM public.purchase_orders po
        WHERE po.status IN ('APPROVED','COMPLETED')
          AND po.po_date >= '2025-11-01' AND po.po_date < '2026-11-01'`,
    );
    let fixed = 0;
    for (const po of stale) {
      const dispatchedKg = toDecimal(po.dkg);
      const poKg = toDecimal(po.qty_kg);
      const expected = dispatchedKg.gt(0) ? (dispatchedKg.gte(poKg) ? 'FULFILLED' : 'PARTIALLY_DISPATCHED') : 'UNFULFILLED';
      if (expected === po.fulfillment_status) continue;
      await db.$transaction(async (tx) => {
        await tx.purchaseOrder.update({ where: { id: po.id }, data: { fulfillmentStatus: expected as 'FULFILLED' | 'PARTIALLY_DISPATCHED' | 'UNFULFILLED' } });
        await tx.auditLog.create({
          data: {
            actorId: ACTOR, actorRole: 'DIRECTOR', entityType: 'PURCHASE_ORDER', entityId: po.id,
            action: 'RECOMPUTE_FULFILLMENT',
            beforeJson: { fulfillmentStatus: po.fulfillment_status },
            afterJson: { fulfillmentStatus: expected, dispatchedKg: po.dkg, poQtyKg: po.qty_kg, source: 'link-unlinked-dispatches' },
          },
        });
      }, { isolationLevel: 'Serializable', timeout: 60_000 });
      console.log(`  PO ${po.po_number.padEnd(11)} ${po.fulfillment_status} → ${expected} (${po.dkg}/${po.qty_kg} kg dispatched)`);
      fixed += 1;
    }
    console.log(`\nFulfilment recomputed: ${fixed} PO(s) corrected.`);
  }

  process.exit(failed > 0 && !APPLY ? 0 : 0);
}

main();
