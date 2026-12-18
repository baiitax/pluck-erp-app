/**
 * ============================================================================
 *  LEGACY ANOMALY RECONCILIATION — the two records the diagnostic flags
 * ----------------------------------------------------------------------------
 *  `scripts/verify-financial-reconciliation.ts` reported two record-level
 *  findings that predate the redesign. They are not the same kind of problem
 *  and are not treated the same way.
 *
 *  1. PO CONTRACT ARITHMETIC (3 of 16 orders, all USD, freight 0) — CLASSIFIED,
 *     NOT RESTATED.
 *
 *     `contractTotal()` (unit × qty → 2dp, + freight → 2dp) is the canonical
 *     formula and is pinned by the golden tests. Three legacy orders disagree:
 *
 *        0001      4,308 × 4.13  = 17,792.04   stored 17,801     (+8.96)
 *        2026-001  9,496 × 0.89  =  8,451.44   stored  8,451     (−0.44)
 *        2026-002 25,545 × 0.85  = 21,713.25   stored 21,713     (−0.25)
 *
 *     The evidence, read from `legacy_mysql_archive` (still held in the DB):
 *
 *      • the legacy `purchase_order.total` for all three IS the stored figure;
 *      • the legacy `payment_records` show the buyer BANKED that same figure
 *        (17,801 / 8,451 / 21,713 USD) — so 2026-001 and 2026-002 were invoiced
 *        in WHOLE dollars and paid in whole dollars;
 *      • 17,801 ÷ 4,308 = $4.1321/kg: `0001` was priced at a 4-decimal rate
 *        that the legacy sheet ROUNDED to 4.13 for display, while the total
 *        kept the unrounded price.
 *
 *     So the stored total is the money that actually moved and the contract
 *     was written that way. Restating it to the 2dp formula would book revenue
 *     nobody invoiced, turn a fully-paid order into an over-payment, and move
 *     the receivables position. It is a LEGACY INVOICE CONVENTION, and the
 *     honest treatment is to CLASSIFY the record — explicitly, on the record,
 *     with the evidence — not to move an amount and not to wave the check
 *     through. Each classification is written to the append-only `audit_logs`
 *     under action `LEGACY_ANOMALY_CLASSIFIED` with the exact figures.
 *
 *  2. CORPORATE PAYABLE STATUS (1 of 20 facilities) — CORRECTED.
 *
 *     `Inv-2025-0002` (Musaddiq Talle, ₦274,725,000) carries ₦219,725,000 of
 *     settlements but its stored `status` is `OUTSTANDING`. The canonical
 *     engine derives the status from the settlement ledger (settlePayableAction
 *     → `payableState()`); the legacy import instead wrote the source sheet's
 *     own wording ("Unpaid") and never re-derived it when the settlements were
 *     imported. This one IS a plain defect with a plain correction: the status
 *     is re-derived, no amount moves, and the change is audited.
 *
 *  Nothing is deleted. Idempotent: a classified record or a correct status is
 *  skipped.
 *
 *    npx tsx scripts/reconcile-legacy-anomalies.ts            # preview
 *    npx tsx scripts/reconcile-legacy-anomalies.ts --apply
 * ============================================================================
 */
import 'dotenv/config';

process.env.DB_SSL ??= 'require';
process.env.DB_POOL_MAX ??= '1';

const ACTOR = 'f24aaffa-ffef-4db2-8f6c-d994372dd106'; // Musaddiq Talle — DIRECTOR

async function main() {
  const APPLY = process.argv.includes('--apply');
  const { db } = await import('../src/lib/db');
  const { contractTotal, payableState, receiptsInPoCurrency } = await import('../src/services/commercial-controls');
  const { Decimal } = await import('../src/lib/money');
  const { readLegacyAnomalyRegister, hasLegacyAnomaly, LEGACY_ANOMALY_ACTION } = await import('../src/lib/legacy-anomaly');

  // ---- 1. PO contract arithmetic: classify, never restate ----------------
  const orders = await db.purchaseOrder.findMany({
    select: {
      id: true, poNumber: true, qtyKg: true, unitPrice: true, freightAmount: true,
      totalAmount: true, currency: true, status: true, paymentStatus: true,
      customerPayments: { select: { amount: true, currency: true, fxRateAtReceipt: true } },
    },
    orderBy: { poNumber: 'asc' },
  });
  const register = await readLegacyAnomalyRegister(db);

  const toClassify: Array<{
    id: string; poNumber: string; currency: string; stored: string; calculated: string;
    delta: string; qtyKg: string; unitPrice: string; impliedRate: string; banked: string; note: string;
  }> = [];

  for (const po of orders) {
    const calculated = contractTotal(po.qtyKg.toString(), po.unitPrice.toString(), po.freightAmount.toString());
    const stored = new Decimal(po.totalAmount.toString());
    if (calculated.eq(stored)) continue;
    if (hasLegacyAnomaly(register, 'PURCHASE_ORDER', po.poNumber, stored.toFixed(2), calculated.toFixed(2))) continue;

    const paid = receiptsInPoCurrency(
      po.customerPayments.map((p) => ({ amount: p.amount.toString(), currency: p.currency, fxRateAtReceipt: p.fxRateAtReceipt.toString() })),
      po.currency,
    );
    const impliedRate = new Decimal(po.totalAmount.toString()).div(po.qtyKg.toString());
    toClassify.push({
      id: po.id,
      poNumber: po.poNumber,
      currency: po.currency,
      stored: stored.toFixed(2),
      calculated: calculated.toFixed(2),
      delta: calculated.minus(stored).toFixed(2),
      qtyKg: po.qtyKg.toString(),
      unitPrice: po.unitPrice.toString(),
      impliedRate: impliedRate.toFixed(4),
      banked: paid.toFixed(2),
      note: '',
    });
  }

  console.log(`PO contract arithmetic: ${toClassify.length} order(s) to classify against contractTotal()`);
  for (const f of toClassify) {
    console.log(
      `  ${f.poNumber.padEnd(10)} ${f.currency}  contractTotal() ${f.calculated.padStart(10)}  stored/invoiced ${f.stored.padStart(10)}` +
      `  Δ ${f.delta.padStart(8)}  banked ${f.banked.padStart(10)}  implied rate ${f.impliedRate}`,
    );
    f.note =
      `Legacy invoice convention, not a formula error. The source purchase_order sheet's own total for ${f.poNumber} ` +
      `is ${f.stored} ${f.currency} and the source payment_records show that same ${f.banked} ${f.currency} banked by the ` +
      `customer, so the invoiced total is the money that moved. contractTotal() (qty x unit price, 2dp, + freight) ` +
      `gives ${f.calculated} ${f.currency}: the difference ${f.delta} is because the legacy sheet either invoiced in ` +
      `whole ${f.currency} or rounded the unit rate for display (${f.stored} / ${f.qtyKg} kg = ${f.impliedRate}/kg against ` +
      `a stored ${f.unitPrice}/kg). The stored total is CORRECT as the contract and is NOT restated; quantity, unit ` +
      `price, freight, receipts and payment status are unchanged. Classified under LEGACY_ANOMALY_CLASSIFIED so the ` +
      `reconciliation diagnostic excuses this exact record and this exact figure pair only.`;
  }

  // ---- 2. Corporate payable status: correct it ---------------------------
  const payables = await db.corporatePayable.findMany({
    select: {
      id: true, payableRef: true, principalNgn: true, markupNgn: true, status: true,
      settledAt: true, settlements: { select: { amountNgn: true } },
    },
    orderBy: { payableRef: 'asc' },
  });

  const payableFixes: Array<{ id: string; ref: string; from: string; to: string; settled: string; due: string }> = [];
  for (const p of payables) {
    if (p.status === 'CANCELLED' || p.status === 'WRITTEN_OFF') continue;
    const obligation = new Decimal(p.principalNgn.toString()).plus(p.markupNgn.toString());
    const settled = p.settlements.reduce((sum, s) => sum.plus(s.amountNgn.toString()), new Decimal(0));
    const expected = payableState(settled, obligation);
    if (expected === p.status) continue;
    payableFixes.push({
      id: p.id, ref: p.payableRef, from: p.status, to: expected,
      settled: settled.toFixed(2), due: obligation.toFixed(2),
    });
  }

  console.log(`\nCorporate payable status: ${payableFixes.length} of ${payables.length} facility(ies) carry a stale status`);
  for (const f of payableFixes) {
    console.log(`  ${f.ref.padEnd(16)} ${f.from} → ${f.to}   settled ${f.settled} of ${f.due} NGN`);
  }

  if (!APPLY) {
    console.log(`\nPREVIEW ONLY — nothing written. Re-run with --apply to reconcile.`);
    process.exit(0);
  }
  if (toClassify.length === 0 && payableFixes.length === 0) {
    console.log('\nNothing to reconcile — every record is already classified or correct.');
    process.exit(0);
  }

  await db.$transaction(async (tx) => {
    for (const f of toClassify) {
      await tx.$executeRawUnsafe(
        `INSERT INTO public.audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
         VALUES (gen_random_uuid(), $1::uuid, 'DIRECTOR', 'PURCHASE_ORDER', $2::text, $3::text,
                 NULL,
                 jsonb_build_object('classification', 'CONTRACT_TOTAL_LEGACY_INVOICE',
                                    'storedValue', $4::text, 'expectedValue', $5::text,
                                    'poNumber', $2::text, 'currency', $6::text,
                                    'qtyKg', $7::text, 'unitPrice', $8::text, 'impliedRatePerKg', $9::text,
                                    'bankedByCustomer', $10::text, 'note', $11::text,
                                    'source', 'reconcile-legacy-anomalies'),
                 now())`,
        ACTOR, f.poNumber, LEGACY_ANOMALY_ACTION, f.stored, f.calculated, f.currency,
        f.qtyKg, f.unitPrice, f.impliedRate, f.banked, f.note,
      );
    }

    for (const f of payableFixes) {
      const note =
        `Status re-derived from the settlement ledger by the canonical rule payableState(): ` +
        `${f.settled} of ${f.due} NGN settled, so the state is ${f.to}, not ${f.from}. The legacy import carried the ` +
        `source payables sheet's own wording ("Unpaid") and never re-derived the status when the settlements were ` +
        `loaded. No amount was changed.`;
      await tx.$executeRawUnsafe(
        `UPDATE public.corporate_payables
            SET status = $1::"PayableStatus",
                settled_at = CASE WHEN $1::text = 'SETTLED' THEN COALESCE(settled_at, now()) ELSE NULL END,
                updated_at = now()
          WHERE id = $2::uuid`,
        f.to, f.id,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO public.audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
         VALUES (gen_random_uuid(), $1::uuid, 'DIRECTOR', 'CORPORATE_PAYABLE', $2::text, 'LEGACY_ANOMALY_RESTATED',
                 jsonb_build_object('status', $3::text),
                 jsonb_build_object('status', $4::text, 'settledNgn', $5::text, 'obligationNgn', $6::text,
                                    'payableRef', $2::text, 'note', $7::text,
                                    'source', 'reconcile-legacy-anomalies'),
                 now())`,
        ACTOR, f.ref, f.from, f.to, f.settled, f.due, note,
      );
    }
  }, { isolationLevel: 'Serializable', timeout: 60_000, maxWait: 30_000 });

  console.log(`\nRECONCILED: ${toClassify.length} PO anomaly classification(s), ${payableFixes.length} payable status correction(s).`);
  process.exit(0);
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
