# Shareable documents

Every document is a **live read of the ledger rendered on one A4 shell**, not a
file that can go stale. `/documents` is the hub; `/documents/<type>/<id>` is the
document; printing is browser-native (`Ctrl/Cmd+P` → save as PDF), so what the
recipient downloads is byte-for-byte what the sender saw.

## Why no PDF library

`@react-pdf/renderer` would mean a second layout language and a second source of
figures. The print route keeps one renderer (React), one set of numbers (the
loaders) and one place to fix a rounding bug. It also keeps the link shareable:
a director can send `…/documents/po-invoice/<id>` and the buyer sees the contract
as of the moment they open it, permission-checked by the same RBAC as every page.

If a signed, immutable artefact is ever required (customs, bank), that is a
different requirement — persist the render and hash it. Until then, live is
safer than a snapshot nobody re-issues.

## Catalogue

| Type | Reference (`id`) | Source tables |
| --- | --- | --- |
| `po-invoice` | purchase order id | purchase_orders, customers, products, bank_accounts |
| `po-terms` | purchase order id | purchase_orders, customer_payments |
| `po-export-order` | purchase order id | purchase_orders, dispatches, export_ledger |
| `po-packing-slip` | purchase order id | purchase_orders (bags, bag size), dispatches |
| `grn` | stock purchase id | stock_purchases (qty, unit cost), suppliers, products |
| `exit-permit` | dispatch id | dispatches (truck, driver, escort), customers |
| `waybill` | dispatch id | dispatches, customers, purchase_orders |
| `daily-log` | `yyyy-mm-dd` | daily_cleaning_logs (raw, clean, waste grades) |
| `supplier-ledger` | supplier id | supplier_advances, stock_purchases, supplier-ledger-engine |
| `payable-ledger` | `all` | corporate_payables, payable_settlements |
| `investment-report` | `all` | investments |

## Rules

- **Every page prints its source.** The footer names the tables and columns; a
  figure that cannot be traced to a column does not go on a document.
- **No derived number is typed by hand.** Document totals are computed from the
  stored columns on every render.
- **Mass balance prints unexplained weight.** The daily log shows RAW, CLEAN,
  waste and the residual, so a deficit is visible instead of being absorbed.
- **Missing record = 404, failed query = DATA UNAVAILABLE.** A mistyped id is a
  `notFound()`; a database fault renders the standard fail-safe block, never a
  zero-filled document.

## Adding a document

1. Add the type to `DocType` and a loader case in `src/lib/documents/loaders.ts`
   (the switch is exhaustive — the compiler will insist).
2. Add the entry to `DOC_DEFINITIONS` in `src/lib/documents/registry.ts` with its
   permission and reference kind.
3. Optionally add a row-level `DocLink` on the list page.
4. `tests/documents-registry.test.ts` pins the catalogue, so update it there too.
