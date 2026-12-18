# Purchase-order receipt forensic investigation

**Historical pre-reset snapshot:** local development PostgreSQL, as queried 2026-12-14. The user subsequently confirmed the dataset was disposable synthetic data and authorized a guarded reset; those snapshot records were erased. The table below is retained as historical evidence, not a description of the rebuilt database. Amounts are USD unless stated. This report is diagnostic; it does not establish whether any receipt in a real bank ledger is erroneous.

## Contract and receipt evidence

| PO | Qty KG | Stored unit price USD/KG | Freight USD | Stored total USD | Qty × stored price + freight | Difference stored − computed | Receipts USD | Excess vs stored total |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| PO-2026-0003 | 23,000.000 | 3.6375 | 29,204.00 | 112,867.36 | 112,866.50 | +0.86 | 161,056.60 | 48,189.24 |
| PO-2026-0006 | 31,000.000 | 3.3424 | 27,450.00 | 131,065.80 | 131,064.40 | +1.40 | 159,975.01 | 28,909.21 |
| PO-2026-0009 | 30,000.000 | 4.2612 | 24,969.00 | 152,806.46 | 152,805.00 | +1.46 | 213,836.08 | 61,029.62 |

| PO | Payment reference | Date | Amount | Currency | FX NGN/USD | Bank reference |
|---|---|---|---:|---|---:|---|
| PO-2026-0003 | RCPT-2026-0002 | 2026-06-21 | 112,867.36 | USD | 1,588.1708 | SWIFT-5120 |
| PO-2026-0003 | RCPT-2026-0003 | 2026-07-01 | 48,189.24 | USD | 1,544.9376 | SWIFT-6031 |
| PO-2026-0006 | RCPT-2026-0005 | 2026-08-10 | 131,065.80 | USD | 1,605.0495 | SWIFT-5061 |
| PO-2026-0006 | RCPT-2026-0006 | 2026-08-20 | 28,909.21 | USD | 1,584.1745 | SWIFT-8479 |
| PO-2026-0009 | RCPT-2026-0008 | 2026-09-19 | 152,806.46 | USD | 1,613.5434 | SWIFT-3247 |
| PO-2026-0009 | RCPT-2026-0009 | 2026-09-29 | 61,029.62 | USD | 1,599.0403 | SWIFT-3090 |

All six use a USD GTBank account. The first receipt on each PO equals the stored invoice total; the later receipt is a separate synthetic reference/date, not an exact duplicate row. This is not a USD/NGN conversion issue or omitted freight. The former seed branch in `prisma/seed.ts` selected the entire invoice for the first payment when `r < 0.4`, then could add another 20–45% of the original invoice under that same branch. The historical receipt action recorded overpayments with a note; the current action rejects them.

The seed also generated total using an unrounded random unit price while persisting a four-place unit price. All 15 existing seed POs fail stored-field arithmetic; the mismatch is independent of the extra synthetic receipts.

**Current status of the arithmetic anomaly.** The rebuilt baseline's 16 PO contracts all pass
stored-field arithmetic within the rounded contract formula, so the 15 seed mismatches are
gone with the erased synthetic snapshot. Three **legacy** orders still differ from the
contract formula by a few cents/dollars and are **classified, not silently excused**:

| PO | Stored total (USD) | `contractTotal()` (USD) |
|---|---|---|
| `0001` | 17,801.00 | 17,792.04 |
| `2026-001` | 8,451.00 | 8,451.44 |
| `2026-002` | 21,713.00 | 21,713.25 |

Each is written to `audit_logs` as a `LEGACY_ANOMALY_CLASSIFIED` row (register:
`src/lib/legacy-anomaly.ts`; writer: `scripts/reconcile-legacy-anomalies.ts --apply`), and
`scripts/verify-financial-reconciliation.ts` excuses **only** an exact classified pair. No
amount was moved: the legacy source and `payment_records` agree with the stored figures.

## Changes and limitations

- Future seed follow-ups only apply to partial first receipts and are capped at the remaining balance after cent rounding, using `src/services/seed-receipts.ts`.
- Future seed contract totals use the same rounded quantity, unit price and freight as the stored fields.
- The receipt mutation already locks the PO with `FOR UPDATE`, normalizes historical amounts, rejects excess, updates status and audits in one transaction. It now also rejects a contract arithmetic mismatch before accepting a receipt. Receipt void/customer-credit allocation remains unimplemented.
- ETL now rejects USD receipts where no historical FX rate exists instead of inventing 1,600; it rejects arithmetic-inconsistent PO source rows rather than silently changing source amounts. Legacy receipt excess still needs a deliberate import/quarantine policy and tests.
- After user confirmation and explicit authorization, a guarded destructive reset erased the synthetic snapshot, including its audit records, and rebuilt the local baseline. The guard requires nonproduction, explicit consent, loopback and marker/identity screening; these checks cannot prove absence of unmarked legacy data. Never infer that another database is safe to reset. Real records require bank evidence and an authorized audited correction/credit classification.
- Regression tests cover bounded synthetic follow-up amounts and stored-price arithmetic; a real PostgreSQL concurrent receipt action test now passes; see `docs/CONCURRENCY_TESTS.md`.

## Diagnostic result

`scripts/verify-financial-reconciliation.ts 2026-12-14`: exit **1**, 15 contract arithmetic mismatches, 3 overpaid POs. Inventory engine identities and EV residual passed, but neither is an independent source reconciliation. One corporate payable is overdue (derived). No go-live sign-off.

*Superseded (current run, 2026-12-16):* exit **0**, 6 PASS / 0 FAIL — roll-forward identities
(4 products × 3 stages), negative stock 0, `Assets − payables − EV` NGN 0.00, PO arithmetic
16 orders / 0 unexplained mismatches / 3 classified legacy anomalies, PO payment states
16 orders / 0 mismatches, corporate payable states 20 facilities / 0 mismatches.
**Sign-off is still NOT GRANTED** — the verifier states this itself; a clean diagnostic does
not replace independent reconciliation, security review or Phases 4–6.

## Rebuilt local baseline (2026-12-14)

The read-only verifier exits 0: 15 PO contracts and their payment states have no mismatches or excess; inventory roll-forward identities, negative stock, EV bridge, and four payable states pass (one payable is derived overdue). These are not independent source reconciliations and do not constitute go-live approval.

**Correction applied (2026-12-16).** One corporate payable was stored `OUTSTANDING` while
₦219,725,000 of ₦274,725,000 was settled. `Inv-2025-0002`
(`6bf01016-a185-4d6d-8663-9d6f54ccde2b`) was corrected to `PARTIALLY_SETTLED` — the status
label only, **no amount moved** — by `reconcilePayableStatuses()` in
`scripts/etl-empty-tables.ts`. `src/services/commercial-controls.ts` now derives payable
state through `payableState()` so the label cannot drift from the settlement rows again.
