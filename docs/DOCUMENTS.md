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

## Persisted snapshots (share links that outlive a session)

A live document needs a session cookie, the app and the database. A **snapshot**
is the same render frozen into one self-contained HTML file in R2 and served by
the `pluck-documents` Worker, so a buyer, a bank or a customs agent can open it
with no account — and it keeps working while the app container is asleep.

How it is produced:

1. `POST /api/documents/<type>/<id>/share` (route handler, permission-checked with
   the same `Permission` the page uses);
2. `src/lib/documents/render-html.tsx` calls the **same** `loadDocument()` and the
   **same** `<DocumentView>` the page renders, and serialises it with
   `renderToStaticMarkup` — no browser, no second layout language;
3. the app's compiled stylesheet is inlined, every script is absent, so the file
   needs no network at all;
4. the file is POSTed to the documents Worker, hashed (SHA-256), stored as
   `documents/<token>.html` and returned as `https://…/d/<26-char-token>`;
5. an `audit_logs` row (`DOCUMENT_SNAPSHOT_CREATED`) records who minted which
   link, for which document, with the hash.

Why it is *not* a screenshot of the page: Next streams, so the first HTML flush
carries the route's `loading.tsx` skeleton and the real markup arrives later as a
React payload only a browser can apply. The first version of this feature
archived exactly that spinner — caught in verification, fixed by rendering the
component tree to a string instead.

Rules:

- **Immutable.** Re-archiving produces a new link; an old link never changes.
  Deleting the R2 object is how a link is revoked.
- **Refused when broken.** A render containing the `DATA UNAVAILABLE` fail-safe is
  rejected (HTTP 409) rather than filed as a document with missing figures.
- **The live page remains the source of truth.** Snapshots exist for the reason
  the earlier note predicted: customs and banks want a fixed artefact. For
  anything else, send the live link.

Configuration (app): `DOCUMENTS_WORKER_URL`, `DOCUMENTS_ARCHIVE_SECRET`.
Configuration (Worker): `ARCHIVE_SECRET` (same value), R2 binding `DOCUMENTS`,
`DATABASE_URL` (only for the warm cron).

Verified against the running build: signed in as the verify bot, filed
`/documents/po-invoice/<id>`, then fetched the returned link with **no cookies** —
`200`, self-contained invoice for PO 7825 (21,000 kg · USD 105,000.00), zero
`<script>` tags, zero external stylesheets, and a bogus token returns `404`.
