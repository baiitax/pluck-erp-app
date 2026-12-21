import { callout, fig, formula, table, worked } from '../md';

export default function ch04(): string {
  return `
# <span class="chnum">Chapter 4</span>Executive Suite & CFO Control Center

<p class="lede">The Director and CFO live in one surface: the CFO Financial Control Center at <code>/</code>. It is the single place where the whole company&rsquo;s position is stated as one number — an asset-backed enterprise value — with a bridge that shows exactly how it was built. This chapter walks every card on that screen, the Executive Dashboard, the liquidity view, the management report and the closing-year pack.</p>

## 4.1 The CFO Financial Control Center at a glance

The control center is the role landing page for both Director and CFO. It reads the current open fiscal period and answers five questions in order: what is the business worth, what did it earn, what does it hold, what does it owe, and does the balance tie.

${fig('shell-director-dashboard', 'The CFO Financial Control Center. Top to bottom: the farm-valuation strip, the four status cards (accounting period, closing FX, asset-backed bridge control, open PO pipeline), the exceptions banner, the IAS 2 profit-and-loss block, the physical movement chain, the balance-sheet snapshot, the from-gross-profit-to-net-profit bridge, and the asset-backed enterprise value line.', { num: '4.1' })}

${fig('cfo-control-center', 'The same screen as the CFO sees it — the widest, deepest version of the control center, including the monthly net-export-revenue chart and the inventory-carrying-value-by-product panel.', { num: '4.2' })}

## 4.2 The farm-valuation strip

The top strip is the poultry division&rsquo;s carrying value, stated once and reused everywhere. It is **not** a separate input: it is the sum of the biological-asset line (IAS 41, live flocks at carrying value net of amortisation) and the farm-inventory line (IAS 2, egg room and feed &amp; vet store at moving-average cost).

${formula('Farm valuation — the single poultry line', `
farmValuationNgn = biologicalAssetsNgn + farmInventoriesNgn
    biologicalAssetsNgn  = live flocks at carrying value, net of amortisation  (IAS 41)
    farmInventoriesNgn   = egg room + feed & vet store at moving-average cost   (IAS 2)
`)} 

Because the strip is the sum of two ledger-derived components, the farm house pack (Chapter 8) and the control center can never disagree about what the farm is worth — they are computing the same addition from the same rows.

## 4.3 The four status cards

${table(
  ['Card', 'What it shows', 'What to do when it turns amber'],
  [
    ['Accounting period', 'The open fiscal period — e.g. *Main Season 2026/27, 01 Nov 2026 – 31 Oct 2027*', 'If the wrong period is open, close or open it at Fiscal Periods (Chapter 7) before posting'],
    ['Closing FX rate', 'The closing NGN/USD rate and its **age in days** against the reporting date — e.g. *1,387.00 · 246 days before the reporting date*', 'A stale rate re-values USD balances at an old price. Refresh the rate at FX Rates (Chapter 7)'],
    ['Asset-backed bridge control', 'The EV bridge variance — *“Bridge ties to EV”* with a variance of ₦0.00', 'Any non-zero variance is a defect to report. It should be structurally impossible'],
    ['Open PO pipeline', 'Count of approved POs not yet fulfilled or dispatched', 'A stuck pipeline is either an unbilled sale or a customer waiting on logistics'],
  ],
)}

${callout('warn', `<span class="callout-title">The FX card is a warning, not decoration</span>
<p>When the closing rate was set **more than 14 days** before the reporting date, the card flags [[STALE_CLOSING_FX]] — printing the rate, its effective date, the age in days and the reporting date — because USD receivables and the domiciliary account are being re-valued at an old price. Refresh the rate before you read the enterprise value as current.</p>`)}

## 4.4 The exceptions banner

Below the cards sits a narrow banner that names the exceptions the engine has detected and grouped by severity — *“2 open exceptions — no critical breaks”*, with the individual warnings listed beneath it. Each can be opened to its record.

${table(
  ['Exception', 'What it means', 'Resolution'],
  [
    ['[[WORKING_CAPITAL_SHORTFALL]]', 'Net working capital is negative: [[tradeReceivables + inventories + supplierAdvances + bankBalances − corporatePayables − tradeCreditors]] (the engine&rsquo;s [[netWorkingCapitalNgn]]), with the exact NGN figure printed in the message', 'Treasury action: collect receivables or extend terms. Chapter 7 covers the mechanics'],
    ['[[STALE_CLOSING_FX]]', 'The closing FX rate was set **more than 14 days** before the reporting date; the message prints the rate, its effective date, the age in days and the reporting date', 'Refresh the FX rate for the reporting date'],
    ['[[VALUATION_BRIDGE_VARIANCE]]', 'The bridge&rsquo;s own running total does not land on EV (severity **CRITICAL**). The identity itself cannot fail; a dropped, duplicated or mis-signed step can', 'Defect — report immediately. Do not accept any EV figure from a screen showing this'],
    ['[[MASS_BALANCE_GAP]]', 'A cleaning run&rsquo;s net clean cost came out negative with clean output greater than zero (severity **HIGH**)', 'Investigate the run immediately — see Chapter 5 and Chapter 11'],
    ['[[SECTION_UNAVAILABLE]]', 'A section of the control center could not be read from its source — the message names the section and the source', 'Check the underlying module; a degraded card is itself a control break'],
  ],
)}

## 4.5 The IAS 2 profit-and-loss block

The dark block in the middle is the income statement the way the company actually makes money. It is built bottom-up from the moving-average cost pools, not from an invoice total:

${table(
  ['Line', 'Definition'],
  [
    ['Net export revenue', 'Revenue approved at purchase-order value, net of nothing — the customer&rsquo;s contracted price'],
    ['Cost of sales', 'COGS of dispatched KG at **clean-unit cost** (IAS 2) plus any direct lands'],
    ['Gross profit', 'Revenue − COGS'],
    ['Operating expenses', 'The cost buckets — logistics, administration, factory, selling'],
    ['Net profit', 'Gross profit − operating expenses'],
  ],
)}

${callout('note', `<span class="callout-title">Why “Revenue − COGS” can look too good</span>
<p>The control center states revenue at PO value and cost of sales at dispatched clean-unit cost. When dispatch is behind sales, revenue is recognised while COGS lags — that is a <em>timing</em> difference the engine reports explicitly, not a fudge. Read the operating-profit line and the stock-write-off line together before you trust the margin.</p>`)}

## 4.6 The physical movement chain

The chain under the P&amp;L is the mass balance made visible: raw KG in, clean and by-product KG out, dispatched KG. It reconciles raw stock to clean stock to dispatch and shows the yield and waste percentages in one ribbon.

${formula('Physical movement — the mass balance identity', `
raw_in  =  clean_out  +  Σ(by-products)  +  unexplainedGapKg

yieldPct  = clean_out / raw_in × 100
wastePct  = Σ(by-products) / raw_in × 100

unexplainedGapKg = raw_in − clean_out − Σ(by-products)
`)} 

A non-zero unexplained gap is not necessarily an error — it can be moisture or a weighing tolerance — but it must be small, explained, and signed off. Chapter 5 walks the cleaning run that produces it.

## 4.7 The balance-sheet snapshot

Six cards state the position as of the reporting date:

${table(
  ['Card', 'What it is', 'Where it comes from'],
  [
    ['Cash &amp; equivalents', 'NGN + USD balances re-valued at closing FX', 'Bank accounts (Chapter 7)'],
    ['Trade receivables', 'Unpaid amount on APPROVED / COMPLETED sales POs', 'Sales purchase orders (Chapter 6)'],
    ['Total inventories', 'Raw + clean + waste at cost / NRV', 'Costing engine (Chapter 5 / 11)'],
    ['Total payables', 'Corporate payables + trade creditors', 'Payables &amp; Sukuk (Chapter 7)'],
    ['Fixed assets', 'Net book value of the fixed-asset register', 'Fixed assets (Chapter 7)'],
    ['Supplier credit', 'Prepaid advances to suppliers — a current asset', 'Supplier advances (Chapter 5)'],
  ],
)}

## 4.8 From gross profit to net profit

The strip beneath the snapshot is the walk from gross profit down to net profit, one deduction per step: operating expenses, stock write-off, and director draws. Each step shows its own link, so a surprising net profit can be traced to exactly one line.

## 4.9 The asset-backed enterprise value

The headline figure at the bottom is the whole point of the screen. It is the accounting identity, printed:

${formula('Asset-backed enterprise value — src/services/valuation-engine.ts', `
EV = Fixed Assets (NBV)
   + Inventories   (raw + clean + waste at cost / NRV)
   + Supplier Credit (prepaid advances — current asset)
   + Bank Balances  (NGN + USD revalued at closing FX)
   + Receivables    (unpaid amount on APPROVED / COMPLETED sales POs)
   + Investments    (current value)
   + Biological Assets (IAS 41, live flocks net of amortisation)
   + Farm Inventories  (egg room, feed & vet store — IAS 2)
   − Total Liabilities (Corporate Payables + Trade Creditors)

Control:  EV == totalAssetsNgn − totalLiabilitiesNgn     (to the kobo)
`)} 

Behind the scenes the valuation engine also builds a **bridge** — a list of steps, one per component, so the screen can show how a running total lands on EV. Three equalities are asserted on every load:

${formula('The three ties the engine asserts', `
valuationTiesOut():            totalAssets − totalLiabilities == EV
bridgeGap:                     EV − bridgeEnd == 0
residual:                      (totalAssets − totalLiabilities) − EV == 0
`)} 

${worked('Worked example — a small but complete EV build', `
<p>Suppose a reporting date produces these component balances (all in ₦ million for readability):</p>

${table(
  ['Component', '₦m'],
  [
    ['Fixed assets (NBV)', '1,120'],
    ['Inventories (raw + clean)', '1,545'],
    ['Supplier credit (advances)', '3.6'],
    ['Bank balances (NGN + USD @ closing)', '282.5'],
    ['Receivables', '1,545'],
    ['Investments', '150'],
    ['Biological assets (poultry)', '18.4'],
    ['Farm inventories', '7.2'],
    ['**Total assets**', '**4,671.7**'],
    ['Total liabilities (payables + creditors)', '4,337.6'],
    ['**Enterprise value**', '**334.1**'],
  ],
)}

<p>Check: 4,671.7 − 4,337.6 = 334.1 — the bridge ties to EV, variance ₦0.00. The screen would print <em>“Bridge reconciles to EV · variance ₦0.00”</em>. If it printed anything else, stop and escalate: the identity cannot fail by rounding because every component is a Decimal carried to the kobo.</p>
`)}

## 4.10 The Executive Dashboard

The Director&rsquo;s own dashboard at [[/dashboard/executive]] is the wider lens: the same numbers, organised around movement and trend rather than the ledger build.

${fig('exec-dashboard', 'The Executive Dashboard at [[/dashboard/executive]], the Director&rsquo;s command view. Where the control center states the position, this screen shows the period&rsquo;s direction of travel.', { num: '4.3' })}

${table(
  ['Panel', 'Question it answers'],
  [
    ['Headline KPIs', 'Are revenue, EV and cash up or down, and by how much?'],
    ['Division split', 'How much of the result came from gum arabic / export versus poultry?'],
    ['Movement charts', 'What happened month by month?'],
    ['Exception pointers', 'What needs a decision this week?'],
  ],
)}

## 4.11 Liquidity

[[/dashboard/liquidity]] is the CFO&rsquo;s cash-runnway view — how many days of cover the company holds, what is about to mature, and what each bucket is funded by.

${fig('liquidity', 'The Liquidity dashboard: cash runway, burn, and maturity buckets, split by currency and instrument.', { num: '4.4' })}

${table(
  ['Liquidity measure', 'How to read it'],
  [
    ['Cash runway', 'Days of operating burn covered by cash and equivalents at the current rate'],
    ['Burn', 'Average daily net cash outflow over the recent window'],
    ['Maturity buckets', 'When liabilities and receivables fall due, so a shortfall can be seen before it bites'],
    ['Currency split', 'How much of the buffer is NGN versus USD — a devaluing NGN reduces the real buffer'],
  ],
)}

## 4.12 Management report and closing-year pack

Two board-level documents close the Executive suite. Both are generated from the live ledger, not typed by hand.

${fig('management-report', 'The monthly Management Report at [[/reports/management]].', { num: '4.5' })}

${fig('closing-year', 'The Closing Year Pack at [[/reports/closing-year]]: the annual executive summary, the balance-sheet component table (opening EV, closing EV, movement) and the bridge control line.', { num: '4.6' })}

${table(
  ['Report', 'Route', 'Cadence', 'What it is for'],
  [
    ['Management Report', '[[/reports/management]]', 'Monthly', 'The internal operating pack — revenue, margin, cash and exceptions for the month'],
    ['Closing Year Pack', '[[/reports/closing-year]]', 'Annual', 'The year-end position: opening EV, closing EV, the movement, and the bridge that ties'],
  ],
)}

${callout('tip', `<span class="callout-title">Read the pack in one order</span>
<p>For a board meeting, read in this order: <strong>EV bridge</strong> (does it tie) → <strong>P&amp;L block</strong> (what was earned) → <strong>physical movement</strong> (what was actually made) → <strong>balance-sheet snapshot</strong> (what is held) → <strong>exceptions</strong> (what needs a decision). If the bridge ties and the movement chain reconciles, the headline EV is trustworthy. If either is off, read nothing else until it is fixed.</p>`)}

## 4.13 Director-only: Farm Records and Database &amp; Exports

Two screens are reachable only by the Director / CFO, through the sidebar entries *Farm Records* and *Database &amp; Exports*.

${table(
  ['Screen', 'Route', 'Access', 'Purpose'],
  [
    ['Farm Records', '[[/dashboard/executive/farm-records]]', 'Director, CFO', 'CRUD console for the poultry division&rsquo;s records — the Director&rsquo;s direct view of farm data'],
    ['Database &amp; Exports', '[[/settings/database]]', '**Director only**', 'Data export beyond the standard reports; a Director-only capability'],
  ],
)}
`;
}
