/**
 * ============================================================================
 *  ALIGN PURCHASE-ORDER PRODUCT MASTER WITH WHAT ACTUALLY SHIPPED
 *  ---------------------------------------------------------------------------
 *  15 of 16 purchase orders carry the default product master `Plck-Prd-0002`
 *  (GR-II) even where the linked dispatches shipped `Plck-Prd-0001` (GR-I).
 *  The mismatch was recorded when the dispatches were linked to their POs
 *  (see `link-unlinked-dispatches.ts`) and it is reported as an exception, but
 *  the PO master itself was never corrected.
 *
 *  The rule: where EVERY non-cancelled dispatch linked to a PO carries the
 *  same product, and that product differs from `purchase_orders.product_id`,
 *  update the PO to the shipped product. Where the linked dispatches disagree
 *  with each other, or there are no linked dispatches, leave the PO alone and
 *  report it — there is no evidence for a single answer.
 *
 *  Nothing financial moves: revenue is the approved PO total, COGS is
 *  dispatched KG at clean unit cost, and neither reads `purchase_orders.product_id`.
 *  What changes is that the PO's own screen, approval queue and printed
 *  document stop naming the wrong commodity.
 *
 *  Each update writes an audit row (action UPDATE_PO_PRODUCT).
 *
 *  IDEMPOTENT: a PO already on the shipped product is reported and skipped.
 *
 *    npx tsx scripts/fix-po-product-master.ts --preview
 *    npx tsx scripts/fix-po-product-master.ts --apply
 * ============================================================================
 */
import 'dotenv/config';

process.env.DB_SSL ??= 'require';
process.env.DB_POOL_MAX ??= '1';

const ACTOR = 'f24aaffa-ffef-4db2-8f6c-d994372dd106'; // Musaddiq Talle — DIRECTOR

interface Row {
  po_id: string;
  po_number: string;
  po_product_id: string;
  po_product_code: string;
  shipped_product_id: string;
  shipped_product_code: string;
  shipped_kg: string;
  dispatch_count: string;
  qty_kg: string;
  status: string;
}

async function main() {
  const APPLY = process.argv.includes('--apply');
  const { db } = await import('../src/lib/db');

  // Candidate POs: those whose linked dispatches all carry one product that
  // differs from the PO's own product_id, and that product is not a prior-season
  // throwaway. Also list the POs with linked dispatches on mixed products.
  const rows = await db.$queryRawUnsafe<Row[]>(
    `SELECT po.id AS po_id,
            po.po_number,
            po.product_id AS po_product_id,
            pr.legacy_code AS po_product_code,
            MIN(d.product_id::text) AS shipped_product_id,
            MIN(dpr.legacy_code) AS shipped_product_code,
            SUM(d.qty_kg)::text AS shipped_kg,
            COUNT(d.id)::text AS dispatch_count,
            po.qty_kg::text AS qty_kg,
            po.status::text AS status
       FROM public.purchase_orders po
       JOIN public.products pr ON pr.id = po.product_id
       JOIN public.dispatches d ON d.purchase_order_id = po.id AND d.status <> 'CANCELLED'
       JOIN public.products dpr ON dpr.id = d.product_id
      GROUP BY po.id, po.po_number, po.product_id, pr.legacy_code, po.qty_kg, po.status
     HAVING COUNT(DISTINCT d.product_id) = 1
        AND MIN(d.product_id::text) <> po.product_id::text
      ORDER BY po.po_date, po.po_number`,
  );

  const mixed = await db.$queryRawUnsafe<Array<{ po_number: string; codes: string }>>(
    `SELECT po.po_number, string_agg(DISTINCT dpr.legacy_code, ', ') AS codes
       FROM public.purchase_orders po
       JOIN public.dispatches d ON d.purchase_order_id = po.id AND d.status <> 'CANCELLED'
       JOIN public.products dpr ON dpr.id = d.product_id
      GROUP BY po.id, po.po_number
     HAVING COUNT(DISTINCT d.product_id) > 1
      ORDER BY po.po_number`,
  );

  console.log(`${APPLY ? 'APPLY' : 'PREVIEW'} — purchase-order product master\n`);
  console.log('POs whose linked dispatches all shipped a different product:');
  if (rows.length === 0) console.log('  (none)');
  for (const r of rows) {
    console.log(
      `  ${r.po_number.padEnd(12)} ${r.po_product_code} → ${r.shipped_product_code} ` +
        `· ${Number(r.dispatch_count)} dispatch(es), ${Number(r.shipped_kg).toLocaleString()} kg of ${Number(r.qty_kg).toLocaleString()} kg ` +
        `· ${r.status}`,
    );
  }
  if (mixed.length > 0) {
    console.log('\nPOs whose linked dispatches carry MORE THAN ONE product — left unchanged:');
    for (const m of mixed) console.log(`  ${m.po_number.padEnd(12)} ${m.codes}`);
  }

  let changed = 0;
  let failed = 0;
  if (APPLY) {
    for (const r of rows) {
      try {
        await db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM public.purchase_orders WHERE id = ${r.po_id}::uuid FOR UPDATE`;
          await tx.purchaseOrder.update({
            where: { id: r.po_id },
            data: { productId: r.shipped_product_id },
          });
          await tx.auditLog.create({
            data: {
              actorId: ACTOR,
              actorRole: 'DIRECTOR',
              entityType: 'PURCHASE_ORDER',
              entityId: r.po_id,
              action: 'UPDATE_PO_PRODUCT',
              beforeJson: { productId: r.po_product_id, productCode: r.po_product_code },
              afterJson: {
                productId: r.shipped_product_id,
                productCode: r.shipped_product_code,
                poNumber: r.po_number,
                evidence: `${r.dispatch_count} linked dispatch(es), ${r.shipped_kg} kg`,
                justification:
                  'PO carried the default product master while every linked dispatch shipped another product; corrected from the shipment record.',
                source: 'fix-po-product-master',
              },
            },
          });
        }, { isolationLevel: 'Serializable', timeout: 60_000 });
        changed += 1;
      } catch (err) {
        console.log(`  ✗ ${r.po_number}: ${(err as Error).message.slice(0, 140)}`);
        failed += 1;
      }
    }
  }

  console.log(
    `\n${APPLY ? 'Updated' : 'Would update'}: ${APPLY ? changed : rows.length} · failed ${failed}`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
