import { callout, fig, formula, table, worked } from '../md';

export default function ch06(): string {
  return `
# <span class="chnum">Chapter 6</span>Commercial Sales, Export Dossier & Logistics

<p class="lede">A sale is only real when a customer purchase order is approved, the goods are dispatched against costed clean stock, and the four customer-facing documents are issued on letterhead. This chapter walks the PO from draft to approval, the dispatch that consumes stock and books cost of sales, the 4-document export dossier, and the share portal that lets a customer — or a bank — open a document without a login.</p>

## 6.1 Customers and purchase orders

The customer register at [[/customers]] holds the buyers. A sales order is raised at [[/sales/purchase-orders]], captured by the HOD or Operations ([[po.capture]]) and approved by the Director or CFO ([[po.approve]]).

${fig('customers', 'The customer register. Each buyer carries the contacts and the purchase orders booked against them.', { num: '6.1' })}

${fig('purchase-orders', 'Sales purchase orders at [[/sales/purchase-orders]]: the approved-order book from which dispatches, invoices and the export dossier are generated.', { num: '6.2' })}

${fig('approve-po', 'Approve PO at [[/sales/approve-po]] — the Director/CFO queue of orders awaiting a signature. Approval is what makes a PO count toward receivables and revenue.', { num: '6.3' })}

${table(
  ['PO state', 'What it means', 'Effect on the books'],
  [
    ['Draft', 'Being prepared; not yet submitted', 'No effect; cannot be shared or dispatched against'],
    ['Submitted / pending', 'Captured, awaiting approval', 'No effect yet'],
    ['Approved', 'Signed by Director or CFO', 'Counts toward trade receivables and net export revenue on the control center'],
    ['Completed', 'Fulfilled and closed', 'Stays in receivables until paid; removed from the open pipeline'],
    ['Rejected / cancelled', 'Refused or withdrawn', 'No effect; excluded from the valuation build'],
  ],
)}

${callout('note', `<span class="callout-title">“Approved” is the hinge for revenue</span>
<p>The valuation engine counts receivables only from purchase orders in status <strong>APPROVED</strong> or <strong>COMPLETED</strong>. A draft PO is a pipeline item, not revenue. That is why the open-PO-pipeline card on the control center and the revenue line on the P&amp;L can both be right at the same time.</p>`)}

## 6.2 Customer payments and realised FX

A receipt against a PO is booked at [[/sales/customer-payments]] (Director / CFO). When the customer pays in USD, the payment is where a **realised** FX gain or loss is crystallised: the Naira received at the settlement rate is compared with the Naira that was booked at the original rate.

${fig('customer-payments', 'Customer Payments at [[/sales/customer-payments]] — receipts against approved POs, with the realised FX comparison where the payment currency differs from the booking currency.', { num: '6.4' })}

${formula('Realised FX gain/loss on a USD receipt — src/services/fx-engine.ts', `
ngnBooked    = amountUsd × bookedFx
ngnReceived  = amountUsd × receiptFx
gainLossNgn  = ngnReceived − ngnBooked        // positive = gain, negative = loss
`)} 

${worked('Worked example — a USD receipt at a stronger rate', `
<p>A customer settles <strong>USD 45,000</strong> that was booked at <strong>₦1,450.0000/USD</strong>. The receipt lands at <strong>₦1,520.0000/USD</strong>.</p>

${table(
  ['Line', 'Arithmetic', 'Result'],
  [
    ['NGN booked', '45,000 × 1,450.0000', '₦65,250,000.00'],
    ['NGN received', '45,000 × 1,520.0000', '₦68,400,000.00'],
    ['**Realised FX gain**', '68,400,000 − 65,250,000', '**₦3,150,000.00**'],
  ],
)}

<p>The gain is realised because the cash has landed; it is booked to the FX gain/loss line and is no longer exposed to rate movement. Contrast this with an <em>unrealised</em> revaluation, which marks an open USD balance to a new closing rate without any cash moving — see Chapter 7.</p>
`)}

${formula('Unrealised FX revaluation of an open USD balance', `
priorNgn    = balanceUsd × priorFx
closingNgn  = balanceUsd × closingFx
gainLossNgn = closingNgn − priorNgn
`)} 

## 6.3 Dispatches — where stock becomes cost of sales

A dispatch at [[/logistics/dispatches]] is the physical shipment of clean gum against a PO. Captured by Operations or HOD ([[dispatches.capture]]), it consumes clean-stock kilograms and books cost of sales at the clean-unit cost.

${fig('dispatches', 'Dispatches &amp; waybills at [[/logistics/dispatches]] — each dispatch moves clean KG out of the warehouse and against an approved purchase order.', { num: '6.5' })}

Two rules keep a dispatch honest. First, it cannot ship more clean KG than is on hand — otherwise the engine raises [[DISPATCH_EXCEEDS_CLEAN]]. Second, the revenue it is linked to must reconcile to the PO — a dispatch unlinked from a PO raises [[DISPATCH_PO_UNLINKED]], and a revenue mismatch raises [[DISPATCH_REVENUE_MISMATCH]].

${formula('Dispatch COGS — cost of sales at clean-unit cost', `
dispatchCogs = qtyKg × cleanAVCO_per_kg

  cleanAVCO_per_kg = the moving-average cost of the clean pool at dispatch
  Dr  Cost of Sales (COGS)
  Cr  Clean Inventory (the clean-stock asset account)
`)} 

${callout('warn', `<span class="callout-title">A dispatch is not an invoice</span>
<p>The dispatch moves the physical stock and books the cost. The <strong>invoice</strong> is one of the four documents in the dossier below, and the <strong>revenue</strong> rides on the approved PO. Keeping those three separate is deliberate: it lets the system recognise that goods have shipped (COGS) even when the invoice is still being prepared, and it lets the margin on a PO be computed from the dispatched cost rather than an estimate.</p>`)}

## 6.4 The 4-document export dossier

For every purchase order the system can produce a customer-facing dossier of four documents on Pluck Agro letterhead, each with its own reference format, and all four can be exported as a single PDF. The route is [[GET /api/pdf/export-dossier/&lt;poId&gt;?doc=&lt;type|all&gt;]], gated on [[po.read]] — the same permission the HTML document pages require.

${table(
  ['Document', '[[doc=]] value', 'Reference format', 'Purpose'],
  [
    ['Commercial invoice', '[[po-invoice]]', '[[PLC-&lt;poNumber&gt;]]', 'The bill: seller, buyer, product, quantity, unit price, total, Incoterm'],
    ['Export packing slip', '[[po-packing-slip]]', '[[PLC-EXP-&lt;poNumber&gt;]]', 'Bags × bag size, net weight and marks for the loaders'],
    ['Wire transfer instructions', '[[po-terms]]', '[[PLC/BANK/PO-&lt;poNumber&gt;]]', 'The bank details and payment terms the customer pays against'],
    ['Shipment acknowledgment', '[[po-export-order]]', '[[PLC-ACK-&lt;poNumber&gt;]]', 'The order as shipped: product, packing, container, BL and milestones'],
  ],
)}

${formula('The dossier request', `
GET /api/pdf/export-dossier/<poId>?doc=all      → all four, one PDF dossier
GET /api/pdf/export-dossier/<poId>?doc=po-invoice

  401 UNAUTHENTICATED   if no session
  403 FORBIDDEN: po.read if the role lacks po.read
`)} 

${callout('tip', `<span class="callout-title">One source for the figures</span>
<p>The dossier does not recompute anything. It calls <code>buildExportSheet</code> — the same function the on-screen document uses — so the numbers on the letterhead PDF are the numbers you saw on screen, to the kobo. If a figure is wrong, it is wrong in the PO, and fixing the PO fixes every document.</p>`)}

## 6.5 The documents hub and the share portal

Every shareable document in the system is reachable from the hub at [[/documents]], grouped by kind. From here a document can be previewed, downloaded, or shared as a secure link.

${fig('documents', 'The Shareable Documents hub at [[/documents]]. Documents are grouped by type — purchase orders, logistics, production, ledgers — and only the documents the signed-in role can open are listed.', { num: '6.6' })}

### The shareable document types

${table(
  ['Type key', 'Document', 'Reads from'],
  [
    ['[[po-invoice]], [[po-terms]], [[po-export-order]], [[po-packing-slip]]', 'The four PO/export documents', 'Purchase order'],
    ['[[grn]]', 'Goods received note', 'Stock purchase'],
    ['[[exit-permit]], [[waybill]]', 'Exit permit and waybill', 'Dispatch'],
    ['[[daily-log]]', 'Daily cleaning log', 'Cleaning log (by date)'],
    ['[[supplier-ledger]]', 'Supplier ledger', 'Supplier'],
    ['[[payable-ledger]]', 'Payable ledger', 'Corporate payable'],
    ['[[investment-report]]', 'Investment report', 'Investment portfolio'],
    ['[[farm-house-financial-pack]]', 'Farm house financial pack', 'Farm daily report (weekly)'],
    ['[[flock-batch-lifecycle]]', 'Flock batch lifecycle', 'Flock batch'],
    ['[[farm-gate-invoice-waybill]]', 'Farm gate invoice / waybill', 'Farm gate sale'],
  ],
)}

### How [[/share/[token]]] works

A share link is a row in [[shared_document_links]] keyed by the **SHA-256 of the token**. The raw token exists only in the URL the recipient holds — the database never stores it — so a leaked database row cannot be replayed as a working link.

${formula('Share-link lifecycle — src/lib/documents/share-portal.ts', `
createShareLink()
  → mint a token, hash it (SHA-256), compute shareRef,
    write audit SHARED_DOCUMENT_CREATED
  → REFUSES to share DRAFT / PENDING / REJECTED / CANCELLED documents

resolveShareLink(rawToken)
  → SHA-256 lookup → classify as:
      ACTIVE · PIN_REQUIRED · LOCKED · EXPIRED · REVOKED · NOT_FOUND

recordShareView()  → bump view_count + last_viewed_at
revokeShareLink()  → stamp revoked_at / revoked_by_id + audit SHARED_DOCUMENT_REVOKED
listActiveShares() → active links for one document (for the dialog)
`)} 

The public route [[/share/[token]]] is **deliberately unauthenticated — the token is the credential** — and it renders one of three things:

${table(
  ['Link state', 'What the recipient sees'],
  [
    ['[[NOT_FOUND]], [[EXPIRED]], [[REVOKED]]', 'A branded landing screen explaining the link is not usable, with the company contact'],
    ['[[PIN_REQUIRED]]', 'A branded 6-digit PIN gate — with a lockout after **5 failed attempts**'],
    ['[[ACTIVE]]', 'The document on the corporate letterhead inside [[SharePortal]]: sticky bar, zoom, Fit Width, dark/paper toggle, **Verify Authenticity** drawer, Copy Link, Print A4, Download PDF and native Share'],
  ],
)}

${callout('note', `<span class="callout-title">Two protections on the share path</span>
<p><strong>Farm scope.</strong> A Farm Manager may only share a farm document that belongs to a site in their resolved farm scope. <strong>Blind counts.</strong> A shared stock count never leaks book balances — the blind-count toggle is enforced at the loader, not in the view. And the link carries <code>noindex, nofollow</code> metadata so search engines never index a shared document.</p>`)}

${table(
  ['Share action', 'Who can do it', 'Effect'],
  [
    ['Create a link', 'The document&rsquo;s own permission ([[po.read]], [[dispatches.read]], …)', 'Writes [[shared_document_links]] + audit; returns the raw token URL once'],
    ['Issue with a PIN', 'Same as create', 'Adds a 6-digit PIN gate; 5 failed attempts locks the link'],
    ['Revoke', 'The creating role / Director / CFO', 'Stamps [[revoked_at]]; the link then renders the REVOKED screen'],
    ['View', 'Anyone holding the raw token (and PIN if set)', 'Increments [[view_count]], sets [[last_viewed_at]]'],
  ],
)}

## 6.6 The export ledger and waste sales

Two further sales surfaces close the chapter. The **Export Ledger** at [[/logistics/export-ledger]] is the record of shipments out of the country — the file the bank and the customs broker work from. **Waste Sales** at [[/sales/waste-sales]] sells the by-product grades (red gum, danger, dust, grade 3 …) and credits their NRV back against the clean cost.

${fig('export-ledger', 'The Export Ledger at [[/logistics/export-ledger]] — the shipment file: container, bill of lading, milestones and value per export order.', { num: '6.7' })}

${fig('waste-sales', 'Waste Sales at [[/sales/waste-sales]]. By-products sold at their net realisable value; the credit is what reduces the clean-gum cost in the costing engine.', { num: '6.8' })}

${formula('Waste sale and the NRV credit it realises', `
wasteRevenue = wasteQtyKg × nrvPerKg        // booked on sale
nrvCredit    = Σ( byProductQty × nrvPerKg ) // credited against clean cost at costing time
`)} 

${callout('tip', `<span class="callout-title">By-products are not free</span>
<p>The value of the by-products is credited back against the clean gum&rsquo;s cost at the moment of the cleaning run, using the NRV rates on the product master. A waste sale therefore does not create a fresh windfall — it realises, in cash, a credit the costing engine has already given the clean gum. If the NRV rates are stale, both the clean cost and the waste margin are wrong; check them on the product master (Chapter 5).</p>`)}

## 6.7 Margin — contract versus dispatch

The margin the export desk actually made on an order is the contract revenue less the **landed** unit cost of the kilograms that shipped — the clean-unit cost plus any lands to get the goods to the port. The engine computes it per order, and also returns the break-even FOB in USD per metric tonne from that same landed cost, which is exactly what the Cost Calculator (Chapter 5) shows as the floor price.

${formula('Contract margin — src/services/costing-engine.ts', `
contractMargin({ qtyKg, unitPrice, currency, fxNgnPerUsd, landedUnitCostNgn }):

  pricePerKgNgn = unitPrice × (currency === 'USD' ? fxNgnPerUsd : 1)
  revenueNgn    = qtyKg × pricePerKgNgn
  cogsNgn       = qtyKg × landedUnitCostNgn
  grossProfit   = revenueNgn − cogsNgn
  marginPct     = grossProfit / revenueNgn × 100          (rounded to 1dp)
  fobUsdPerMt   = (landedUnitCostNgn × 1000) / fxNgnPerUsd   // break-even FOB USD/MT
`)}

${worked('Worked example — margin on a 22MT dispatch', `
<p>A PO sells <strong>22,000.000 kg</strong> of clean grade-1 at <strong>USD 2.05/kg</strong> (FOB), booked at <strong>₦1,450.0000/USD</strong>. The landed unit cost of the dispatched lot — its clean-unit cost of ₦1,800.00/kg plus ₦50.00/kg of freight and port charges — is <strong>₦1,850.00/kg</strong>.</p>

${table(
  ['Line', 'Arithmetic', 'Result'],
  [
    ['Contract revenue (USD)', '22,000 × 2.05', 'USD 45,100.00'],
    ['Contract revenue (₦)', '45,100 × 1,450.0000', '₦65,395,000.00'],
    ['Landed cost (COGS)', '22,000 × 1,850.00', '₦40,700,000.00'],
    ['**Margin**', '65,395,000 − 40,700,000', '**₦24,695,000.00**'],
    ['**Margin %**', '24,695,000 ÷ 65,395,000', '**37.8%**'],
  ],
)}

<p>Check the break-even the same call returns: (₦1,850 × 1000) ÷ 1,450 = <strong>USD 1,275.86 per metric tonne</strong> FOB. The order sells at USD 2,050/MT, comfortably above it. And notice the cost is the <em>landed</em> cost of the shipped lot, traceable to the exact cleaning runs that produced its kilograms — not a blended period figure.</p>
`)}
`;
}
