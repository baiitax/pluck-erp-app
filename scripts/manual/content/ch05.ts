import { callout, fig, formula, table, worked } from '../md';

export default function ch05(): string {
  return `
# <span class="chnum">Chapter 5</span>Gum Arabic Procurement, Milling & Blind Counts

<p class="lede">This is where the numbers come from. Raw gum arabic arrives by the tonne, is cleaned into grades and by-products, is costed by moving average, and is counted blind so that the book and the floor have to agree. Everything downstream — margin, enterprise value, export price — rests on the arithmetic in this chapter, so the system refuses to let it drift.</p>

## 5.1 The supplier register

The supplier book at [[/suppliers]] holds the vendors who sell raw gum and the vendors who supply the mill.

${fig('suppliers', 'The supplier register. Each supplier carries its contact details and the advances and purchases that have been booked against it.', { num: '5.1' })}

${table(
  ['Supplier action', 'Permission', 'What it does'],
  [
    ['Create supplier', '[[suppliers.write]]', 'Adds a vendor; the record is then available to stock purchases and advances'],
    ['Book a purchase', '[[stock.capture]]', 'Records a weighbridge receipt against the supplier'],
    ['Book an advance', '[[advances.capture]]', 'Records cash paid to the supplier before delivery'],
  ],
)}

## 5.2 Stock purchases — the weighbridge receipt

A stock purchase is the raw-material intake. It is captured at [[/procurement/stock-purchases]] by Operations staff ([[stock.capture]]) and approved by the HOD ([[stock.approve]]). The one rule that matters: **a cleaning run cannot debit more raw KG than the product&rsquo;s approved purchases hold.**

${fig('stock-purchases', 'Stock purchases — the weighbridge receipts that build the raw-material position. Quantity is in kilograms to three decimal places; unit cost is Naira per kilogram.', { num: '5.2' })}

${table(
  ['Field', 'Type', 'Validation'],
  [
    ['Supplier', 'uuid', 'Must be an existing supplier'],
    ['Product / grade', 'uuid', 'The raw grade being received'],
    ['Quantity (KG)', 'decimal(…,3)', 'Positive — [[qtyKg]] minimum 0.001'],
    ['Bags', 'integer', 'Optional; at least 1 if given'],
    ['Unit cost (₦/KG)', 'decimal', 'Zero or positive'],
    ['Purchase date', 'date', 'The business date the stock was received'],
  ],
)}

${fig('stock-purchase-approve', 'Approve Stock at [[/procurement/stock-purchases/approve]]. The HOD (maker) captures; the Director or CFO (checker) approves. Dual control is enforced in the action, so the capturer cannot approve their own receipt.', { num: '5.3' })}

## 5.3 Supplier advances

An advance is money paid to a supplier **before** the goods arrive. It is a current **asset** — the company is owed stock — and it is why the balance-sheet card *Supplier credit* exists on the control center.

${table(
  ['Advance field', 'Value'],
  [
    ['Entry type', '[[DISBURSEMENT]], [[REFUND]] or [[ADJUSTMENT]]'],
    ['Amount (₦)', 'Signed decimal — a refund is a negative movement'],
    ['Product', 'Optional — the grade the advance is for'],
    ['Bank account', 'Optional — which account paid it'],
    ['Description', 'Free text, up to 500 characters'],
    ['Transaction date', 'The date the cash moved'],
  ],
)}

${callout('note', `<span class="callout-title">Why advances are an asset, not an expense</span>
<p>An advance is cash that has left the bank but has not yet become stock. Until the weighed stock purchase arrives, the company holds a claim on the supplier. The valuation engine counts it as <em>supplier credit</em> in the enterprise-value build — see Chapter 4 and Chapter 11.</p>`)}

## 5.4 The daily cleaning run — raw in, eight grades out

The cleaning run at [[/inventory/daily-cleaning]] is the heart of the mill. Raw gum goes in; clean output plus eight named by-product grades come out; the mass balance must tie.

${fig('daily-cleaning', 'Daily Cleaning. Raw KG in, clean output, and the eight by-product grades out — the mass balance is computed live as the figures are entered.', { num: '5.4' })}

The eight by-product grades are fixed keys in the schema ([[cleaningLogSchema]] and the costing engine&rsquo;s by-product map):

${table(
  ['By-product key', 'Label in the system'],
  [
    ['[[redGumKg]]', 'Red gum'],
    ['[[dangerKg]]', 'Danger'],
    ['[[stoneGumKg]]', 'Stone gum'],
    ['[[tsakiKg]]', 'Tsaki'],
    ['[[dustKg]]', 'Dust'],
    ['[[grade3Kg]]', 'Grade 3'],
    ['[[powderKg]]', 'Powder'],
    ['[[grade2SpecialKg]]', 'Grade 2 Special'],
  ],
)}

${formula('The mass balance — the rule that cannot break', `
rawUsedKg  =  cleanOutputKg
           +  redGumKg + dangerKg + stoneGumKg + tsakiKg
           +  dustKg   + grade3Kg + powderKg   + grade2SpecialKg
           +  unseenLossKg

i.e.  Σ(all outputs, incl. unseen loss)  ==  raw input
`)} 

At capture time the form refuses a run whose outputs exceed the raw input, with the validation message:

${formula('Capture-time refusal — src/schemas/index.ts', `
MASS_BALANCE_EXCEEDED: clean output and waste exceed raw input.
`)}

At approval time the action re-checks the full identity (including unseen loss) and refuses a mismatch with:

${formula('Approval-time refusal — src/actions/factory.ts', `
MASS_BALANCE_EXCEEDED_OR_UNSEEN_LOSS_MISMATCH
`)}

## 5.5 What happens when a cleaning run is approved

Approval is where the stock actually moves. In a single transaction the action: locks the cleaning-log row and the product row [[FOR UPDATE]]; asserts dual control (the officer who recorded the shift may not approve it); checks the mass balance; checks that enough approved RAW stock exists to debit; then flips the log to [[APPROVED]], records the approver, writes the audit row, and revalidates every affected screen.

${formula('The RAW-stock availability check at approval', `
available_raw_kg =  Σ(approved stock purchases for this product, dated <= production date)
                  − Σ(approved cleaning logs for this product, excluding reconciliation
                      adjustments and this row) × raw_used_kg
                  + Σ(posted RAW-stage stock-reconciliation adjustments)

refuse if  rawUsedKg > available_raw_kg
`)} 

${callout('warn', `<span class="callout-title">The exact message if raw stock is short</span>
<p>If a cleaning run tries to debit more raw than exists, the action refuses with <code>RAW_STOCK_INSUFFICIENT: this log debits &lt;X&gt; kg of raw stock but only &lt;Y&gt; kg is on hand for this product. Record the stock intake (stock purchase) for this grade, or post a stock reconciliation, before approving the cleaning log.</code> The fix is the obvious one: book the missing intake or post the reconciliation first.</p>`)}

${fig('daily-cleaning-approve', 'Approve Cleaning at [[/inventory/daily-cleaning/approve]] — the HOD&rsquo;s queue of submitted cleaning runs. Approving one posts the mass balance and moves the stock.', { num: '5.5' })}

## 5.6 Costing — the moving average that values every grade

Approving a run does not merely move kilograms; it re-costs them. The costing engine ([[src/services/costing-engine.ts]]) computes each run&rsquo;s raw cost from the raw AVCO, allocates the period&rsquo;s conversion pool by clean output share, credits the by-products at their net realisable value, and lands a clean unit cost. The full derivation is printed in Chapter 11; the four lines that matter are:

${formula('Costing a run — the four decisive identities', `
rawCost            = rawUsedKg × rawAVCO_per_kg
conversionAllocated = periodConversionPool × (runCleanOut / periodTotalCleanOut)
nrvCredit          = Σ( byProductQty × nrv_per_kg )
netCleanCost       = rawCost + conversionAllocated − nrvCredit
cleanUnitCost      = netCleanCost / cleanOutputKg
`)} 

${worked('Worked example — cost a cleaning run', `
<p>A run consumes <strong>1,000.000 kg</strong> of raw gum at a raw AVCO of <strong>₦1,200.00/kg</strong>. It produces <strong>720.000 kg</strong> clean, and <strong>260.000 kg</strong> of by-products whose total NRV credit is <strong>₦48,000</strong>. The period conversion pool is ₦4,000,000 spread over a period clean output of 20,000 kg, so this run&rsquo;s share is 720 / 20,000 = 3.6%.</p>

${table(
  ['Step', 'Arithmetic', 'Result'],
  [
    ['Raw cost', '1,000.000 × ₦1,200.00', '₦1,200,000.00'],
    ['Conversion allocated', '₦4,000,000 × 3.6%', '₦144,000.00'],
    ['Less NRV credit', '− ₦48,000.00', '(₦48,000.00)'],
    ['**Net clean cost**', '1,200,000 + 144,000 − 48,000', '**₦1,296,000.00**'],
    ['**Clean unit cost**', '1,296,000 ÷ 720.000', '**₦1,800.00 / kg**'],
  ],
)}

<p>Mass balance: 720 clean + 260 by-products = 980.000 kg against 1,000.000 kg raw leaves an <em>unexplained gap of 20.000 kg</em> (2%) — small enough to be moisture and weighing tolerance, but it must be explained and signed. Yield = 720 / 1,000 = 72.0%; waste = 260 / 1,000 = 26.0%.</p>
`)}

${callout('danger', `<span class="callout-title">If net clean cost goes negative</span>
<p>With clean output greater than zero, a net clean cost below zero is impossible in a sound run — it would mean the by-products are worth more than the raw and conversion combined. The engine refuses to compute a unit cost and raises <code>MASS_BALANCE_GAP</code> at <strong>HIGH</strong> severity with the exact message: <em>&ldquo;By-product NRV credit (&lt;X&gt; NGN) exceeds raw + conversion cost (&lt;Y&gt; NGN). Check the NRV rates on the product master before posting this run.&rdquo;</em> Do not approve the run. Check the by-product quantities and their NRV figures first; the cause is almost always an out-of-scale by-product number or a mis-keyed NRV.</p>`)}

## 5.7 Grade transfers and powder milling

Once clean gum exists, it can be moved between grades or milled to powder. A transfer at [[/inventory/transfers]] moves quantity from one product/grade to another without changing total stock; a powder-milling action converts clean gum to powder at a yield. Both are captured by Operations ([[transfers.capture]]) and are fully logged.

${fig('transfers', 'Grade transfers at [[/inventory/transfers]] — moving quantity between grades while preserving total kilograms.', { num: '5.6' })}

## 5.8 Products and pricing

The product master at [[/inventory/products]] defines every grade — raw, clean and by-product — and its pricing. It is the reference the costing engine and the sales desk both read.

${fig('products', 'Products &amp; Pricing. Each grade is a row here; the clean grades are what the export desk quotes against.', { num: '5.7' })}

## 5.9 Blind stock counts

The stock count at [[/inventory/stock-counts]] is deliberately **blind**: the person on the floor enters what they physically count, and the system hides the book figure until the count is submitted. That is what makes the count a control rather than a rubber stamp — a counter who can see the expected number will unconsciously converge on it.

${fig('stock-counts', 'The blind stock count. The floor view masks the book figures; the counter enters what is physically present, and the variance is computed only after submission.', { num: '5.8' })}

${table(
  ['Step', 'Who', 'What happens'],
  [
    ['Count sheets issued', 'HOD / Operations', 'A count is opened; the floor view shows the grades to count with **no book quantity**'],
    ['Physical count entered', 'Operations', 'Quantities entered per grade — kilograms to three decimal places'],
    ['Count verified', 'HOD ([[reconciliation.approve]])', 'The count is accepted and the book quantity is revealed for comparison'],
    ['Variance computed', 'System', '[[variance = counted − book]]; a non-zero variance creates the reconciliation'],
    ['Reconciliation posted', 'HOD / CFO', 'The adjustment posts to the ledger and writes an audit row'],
  ],
)}

## 5.10 Variance reconciliation

The reconciliation workbench at [[/inventory/reconciliation]] is the CFO&rsquo;s view of every count variance: what was counted, what the book said, the difference, and whether it has been posted.

${fig('stock-reconciliation', 'Stock Reconciliation at [[/inventory/reconciliation]] — the CFO&rsquo;s variance workbench. Each line is a grade whose counted quantity differed from the book.', { num: '5.9' })}

${formula('Variance and its posting', `
variance_kg  =  counted_kg  −  book_kg

  variance > 0  →  stock gain (adjustment_qty_kg positive)
  variance < 0  →  stock loss (adjustment_qty_kg negative)

posted adjustment flows into the RAW availability check (section 5.5)
and into the valuation engine&rsquo;s inventory component.
`)} 

${callout('tip', `<span class="callout-title">A variance is information, not a mistake</span>
<p>A posted reconciliation is how the ledger is told the floor and the book disagreed. The system would rather see a small, explained variance every month than a large unexplained one at year end. What it will not do is silently clamp a negative balance to zero — a negative stock figure is reported as a <code>NEGATIVE_STOCK</code> exception so it can be fixed at source.</p>`)}

## 5.11 Stock reconciliation exceptions

The inventory engine raises a family of exceptions that surface in the control center and on the stock screens:

${table(
  ['Exception', 'Meaning', 'Action'],
  [
    ['[[NEGATIVE_STOCK]]', 'More was received/dispatched than exists — the stock on hand would go negative', 'Find the bad row: a cleaning run debiting more raw than held, or a dispatch exceeding clean stock'],
    ['[[NEGATIVE_WASTE]]', 'More waste was sold than was generated', 'Check the waste-sale quantity against the cleaning runs that produced the grade'],
    ['[[DISPATCH_EXCEEDS_CLEAN]]', 'A dispatch shipped more clean KG than was on hand', 'An unrecorded cleaning run or a mis-keyed dispatch'],
    ['[[RECONCILIATION_PENDING]]', 'A count has a variance that has not been posted', 'Post the reconciliation at [[/inventory/reconciliation]]'],
    ['[[UNSEEN_LOSS_ANOMALY]]', 'The unexplained gap on a run is implausibly large', 'Re-check the run&rsquo;s inputs and by-product figures'],
    ['[[YIELD_IMPLAUSIBLE]]', 'A run&rsquo;s yield is outside any believable band', 'Confirm the raw input and clean output are in the right units'],
  ],
)}

## 5.12 The cost calculator

[[/tools/cost-calculator]] is a planning tool: it takes a 22-metric-tonne container and works the unit economics from the costed clean lot through to a break-even FOB price. It is where the export desk tests whether a quote makes money before it is sent.

${fig('cost-calculator', 'The Cost Calculator at [[/tools/cost-calculator]] — 22MT container unit economics and break-even FOB. It reads the costed clean unit cost and applies the container&rsquo;s freight, logistics and fee assumptions to land a break-even price.', { num: '5.10' })}

${callout('note', `<span class="callout-title">Planning, not posting</span>
<p>The cost calculator is a what-if surface. Nothing it shows is written to the ledger — it uses the live clean unit cost as an input and lets a planner vary freight and fees to see the break-even. The actual margin on a sale is computed from the dispatched COGS, in Chapter 6.</p>`)}
`;
}
