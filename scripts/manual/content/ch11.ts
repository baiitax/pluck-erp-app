import { callout, formula, table, worked } from '../md';

export default function ch11(): string {
  return `
# <span class="chnum">Chapter 11</span>The Formula Compendium

<p class="lede">Every number the ERP shows is computed by one of the pure engines in <code>src/services/*</code>. This chapter prints those formulas verbatim — the arithmetic, the Decimal.js rounding, the journal legs each one posts, and a worked Naira, USD or kilogram example. If you want to check a screen against the maths, check it here.</p>

## 11.1 How the money arithmetic is done

All money maths runs through [[src/lib/money.ts]] on **Decimal.js** — never JavaScript floats. That is what lets a mass balance “tie to the kobo”.

${formula('Precision conventions — src/lib/money.ts', `
money(v)   → 2 decimal places, ROUND_HALF_UP        // NGN and USD amounts
rate(v)    → 4 decimal places                        // exchange rates, per-unit rates
kg(v)      → 3 decimal places                        // kilograms
toDecimal() → exact Decimal from string | number
usdToNgn(usd, fx) = usd × fx                          // then money(...)
`)} 

${table(
  ['Kind', 'Helper', 'Precision', 'Example'],
  [
    ['Money', '[[money()]]', '2dp HALF_UP', '[[₦1,544,644.92]]'],
    ['Rate', '[[rate()]]', '4dp', '[[1,387.0000]]'],
    ['Kilograms', '[[kg()]]', '3dp', '[[1,250.000 kg]]'],
  ],
)}

## 11.2 Costing — IAS 2 raw, clean, waste

${formula('Cost a cleaning run — src/services/costing-engine.ts · costRun()', `
rawCost              = rawUsedKg × rawAVCO_per_kg
conversionAllocated  = periodConversionPool × (runCleanOut / periodTotalCleanOutputKg)
nrvCredit            = Σ ( byProductKg[grade] × nrvPerKg[grade] )   over 9 grade keys
netCleanCost         = rawCost + conversionAllocated − nrvCredit
cleanUnitCost        = netCleanCost / cleanOutputKg                  (0 when cleanOut = 0)

yieldPct             = cleanOutputKg / rawUsedKg × 100
wastePct             = Σ(byProducts) / rawUsedKg × 100
unexplainedGapKg     = rawUsedKg − cleanOutputKg − Σ(byProducts)

The 9 by-product keys: redGumKg · dangerKg · stoneGumKg · tsakiKg
                       dustKg · grade3Kg · powderKg · grade2SpecialKg · unseenLossKg

Guard: if netCleanCost < 0 and cleanOutputKg > 0  →  AccountingException
       MASS_BALANCE_GAP (severity HIGH)
`)} 

${worked('Worked example — costRun()', `
<p>rawUsedKg = 1,000.000 · rawAVCO = ₦1,200.00/kg · cleanOutputKg = 720.000 · by-products 260.000 kg with NRV credit ₦48,000 · period conversion pool ₦4,000,000 over 20,000 kg clean.</p>

${table(
  ['Step', 'Arithmetic', 'Result'],
  [
    ['rawCost', '1,000.000 × 1,200.00', '₦1,200,000.00'],
    ['conversionAllocated', '4,000,000 × (720 / 20,000)', '₦144,000.00'],
    ['nrvCredit', 'Σ(qty × nrv)', '₦48,000.00'],
    ['netCleanCost', '1,200,000 + 144,000 − 48,000', '₦1,296,000.00'],
    ['cleanUnitCost', '1,296,000 ÷ 720.000', '₦1,800.00/kg'],
    ['yield / waste', '720/1,000 · 260/1,000', '72.0% · 26.0%'],
    ['unexplainedGapKg', '1,000 − 720 − 260', '20.000 kg'],
  ],
)}
`)}

${formula('Raw AVCO and clean AVCO pool — rawAvco(), cleanAvcoPool()', `
rawAVCO_per_kg   = totalRawCostNgn / totalRawQtyKg      (0 when qty = 0)
cleanAVCO_per_kg = totalCleanCostNgn / totalCleanQtyKg  (the pool the dispatch draws from)
`)} 

${formula('Dispatch COGS and contract margin — dispatchCogs(), contractMargin()', `
dispatchCogs(qtyKg, cleanAvcoPerKg) = money(qtyKg × cleanAvcoPerKg)

contractMargin({ qtyKg, unitPrice, currency, fxNgnPerUsd, landedUnitCostNgn }):
  pricePerKgNgn = unitPrice × (currency === 'USD' ? fxNgnPerUsd : 1)
  revenueNgn    = qtyKg × pricePerKgNgn
  cogsNgn       = qtyKg × landedUnitCostNgn
  grossProfit   = revenueNgn − cogsNgn
  marginPct     = grossProfit / revenueNgn × 100        (1dp)
  fobUsdPerMt   = (landedUnitCostNgn × 1000) / fxNgnPerUsd    // break-even FOB USD/MT
`)} 

${worked('Worked example — dispatch COGS and margin', `
<p>Dispatch 22,000 kg clean at cleanAVCO ₦1,800.00/kg; the order sells at USD 2.05/kg, booked at ₦1,450.0000/USD, landed cost ₦1,850.00/kg.</p>

${table(
  ['Line', 'Arithmetic', 'Result'],
  [
    ['dispatchCogs', '22,000 × 1,800.00', '₦39,600,000.00'],
    ['Revenue (USD → ₦)', '22,000 × 2.05 × 1,450', '₦65,395,000.00'],
    ['Landed COGS', '22,000 × 1,850.00', '₦40,700,000.00'],
    ['Gross profit', '65,395,000 − 40,700,000', '₦24,695,000.00'],
    ['Margin %', '24,695,000 ÷ 65,395,000 × 100', '37.8%'],
    ['Break-even FOB', '(1,850 × 1000) ÷ 1,450', 'USD 1,275.86 / MT'],
  ],
)}

<p>Journal for the dispatch cost: <em>Dr 5110 COGS — export ₦39,600,000 / Cr 1430 Clean inventory ₦39,600,000</em>.</p>
`)}

${callout('note', `<span class="callout-title">Conversion is allocated by output share, not by run</span>
<p>The period&rsquo;s conversion pool is spread across the period&rsquo;s clean output; each run takes the share its clean kilograms represent. That is why a run&rsquo;s clean unit cost depends on the pool and the total output, not on its own raw weight alone.</p>`)}

## 11.3 Valuation — asset-backed enterprise value

${formula('Enterprise value — src/services/valuation-engine.ts · computeEnterpriseValuation()', `
EV = fixedAssetsNgn          (NBV of the fixed-asset register)
   + inventoriesNgn          (raw + clean + waste at cost / NRV)
   + supplierCreditNgn       (prepaid supplier advances — current asset)
   + bankBalancesNgn         (NGN + USD revalued at closing FX)
   + receivablesNgn          (unpaid on APPROVED / COMPLETED sales POs)
   + investmentsNgn          (current value)
   + biologicalAssetsNgn     (IAS 41, live flocks net of amortisation)
   + farmInventoriesNgn      (egg room, feed & vet store — IAS 2)
   − totalLiabilitiesNgn     (corporate payables + trade creditors)

farmValuationNgn = biologicalAssetsNgn + farmInventoriesNgn    // derived, never an input
totalAssetsNgn   = fixedAssets + inventories + supplierCredit + bankBalances
                 + receivables + investments + biologicalAssets + farmInventories
EV               = totalAssetsNgn − totalLiabilitiesNgn
`)} 

${formula('The three ties the engine asserts — valuationTiesOut(), valuationBridge()', `
residual  = (totalAssetsNgn − totalLiabilitiesNgn) − enterpriseValueNgn   → 0
bridgeGap = enterpriseValueNgn − bridgeEnd (running total of the bridge)   → 0
ties      = residual.isZero() && bridgeGap.isZero()
`)} 

${formula('Net working capital — the control-center measure', `
netWorkingCapitalNgn = tradeReceivablesNgn + inventoriesNgn + supplierAdvancesNgn
                     + bankBalancesNgn − corporatePayablesNgn − tradeCreditorsNgn
  < 0  →  WORKING_CAPITAL_SHORTFALL exception
`)} 

${worked('Worked example — the EV build', `
<p>Component balances in ₦ million:</p>

${table(
  ['Component', '₦m'],
  [
    ['Fixed assets (NBV)', '1,120.00'],
    ['Inventories (raw + clean)', '1,545.00'],
    ['Supplier credit (advances)', '3.63'],
    ['Bank balances', '282.52'],
    ['Receivables', '1,545.00'],
    ['Investments', '150.00'],
    ['Biological assets', '18.40'],
    ['Farm inventories', '7.20'],
    ['**Total assets**', '**4,671.75**'],
    ['Total liabilities (payables + creditors)', '4,337.60'],
    ['**Enterprise value**', '**334.15**'],
  ],
)}

<p>Check: 4,671.75 − 4,337.60 = 334.15. Residual 0.00, bridgeGap 0.00 → <em>ties</em>. The screen prints <em>“Bridge reconciles to EV · variance ₦0.00”</em>.</p>
`)}

## 11.4 FX — realised and unrealised

${formula('FX engine — src/services/fx-engine.ts', `
resolveFx(bundle)      → picks the applicable rate for the date
requireClosingFx()     → throws if no closing rate can be resolved
revalueUsdAtClosing(amountUsd, closingFx) = usdToNgn(amountUsd, closingFx)

realisedFxGainLoss(amountUsd, bookedFx, receiptFx):
  ngnBooked   = money(amountUsd × bookedFx)
  ngnReceived = money(amountUsd × receiptFx)
  gainLossNgn = ngnReceived − ngnBooked

unrealisedFxRevaluation(balanceUsd, priorFx, closingFx):
  priorNgn    = money(balanceUsd × priorFx)
  closingNgn  = money(balanceUsd × closingFx)
  gainLossNgn = closingNgn − priorNgn

fxDeltaPct(latest, prior) = (latest − prior) / prior × 100      (0 if prior ≤ 0)
`)} 

${worked('Worked example — realised vs unrealised', `
<p><strong>Realised.</strong> A USD 45,000 receipt booked at ₦1,450.0000 settles at ₦1,520.0000. Gain = 45,000 × (1,520 − 1,450) = <strong>₦3,150,000.00</strong>.</p>
<p><strong>Unrealised.</strong> An open USD 20,000 balance moves from a prior rate of ₦1,450.0000 to a closing rate of ₦1,500.0000. Gain = 20,000 × (1,500 − 1,450) = <strong>₦1,000,000.00</strong>, booked to 7110 FX gain/loss <em>Dr 1130 Bank / Cr 7110</em> (or the reverse for a loss).</p>
`)}

## 11.5 Poultry — IAS 41 and egg economics

${formula('Mortality — src/services/poultry-engine.ts · assessMortality()', `
normalCapBirds  = ceil(openingBirds × dailyNormalMortalityCapPct / 100)
excessDeadBirds = max(0, mortalityCount − normalCapBirds)
isAbnormal      = excessDeadBirds > 0
mortalityPct    = round2(mortalityCount / openingBirds × 100)
closingBirds    = openingBirds − mortalityCount − culledCount

abnormalMortalityWriteOff = round2( carryingBiologicalValueNgn × excessDeadBirds / openingBirds )
  Dr 5140 Abnormal mortality loss / Cr 1560 (or 1550) Biological asset
`)} 

${formula('Capitalise growing costs — capitaliseGrowingCosts()', `
totalCapitalised = feedCostNgn + vetCostNgn
  Dr 1550 BIOLOGICAL_GROWING      totalCapitalised
  Cr 1440 FEED_STORE              feedCostNgn
  Cr 1450 VET_STORE               vetCostNgn
`)} 

${formula('Layer amortisation — planLayerAmortization()', `
residualFloor = liveBirds × residualValuePerBirdNgn
carryingNow   = capitalizedPointOfLayTotalNgn − accumulatedAmortizationNgn
straightLine  = max(0, capitalizedTotal − residualFloor) / expectedLayingMonths
charge        = min( max(0, carryingNow − residualFloor), straightLine )
  if carryingNow − charge < residualFloor: charge = max(0, carryingNow − residualFloor)
  Dr 5130 FARM_COGS / Cr 1569 ACCUM_AMORTIZATION
`)} 

${formula('Egg cost transfer — transferEggProductionCost()', `
unitCostPerEgg   = rate(dailyLayingCostNgn / goodSalableEggs)          // 4dp
totalTransferred = round2(unitCostPerEgg × goodSalableEggs)
  Dr 1470 EGG_ROOM / Cr 5130 FARM_COGS
  if goodSalableEggs = 0 or dailyCost ≤ 0: nothing transferred; chargedToPnl = true
`)} 

${formula('Egg counting and KPIs', `
EGGS_PER_CRATE = 30
eggsToCrates(n): crates = floor(n/30); loose = n mod 30
cratesToEggs(c, l) = c × 30 + l
eggLineTotal(c, l, pricePerEgg) = round2(cratesToEggs × pricePerEgg)

henDayProductionPct = totalEggsCollected / openingLiveHens × 100        (2dp)
broilerFCR          = round2(feedConsumedKg / liveweightGainedKg)
layerFeedPerCrate   = round2(feedConsumedKg / cratesProduced)
feedCostPerCrate    = money(feedCostNgn / cratesProduced)
feedRunwayDays      = floor(feedOnHandKg / avgDailyConsumptionKg)      (null if consumption ≤ 0)
`)} 

${worked('Worked example — abnormal mortality and daily egg cost', `
<p><strong>Mortality.</strong> 4,000 birds carried at ₦3,600,000, tolerance 0.50%, 35 dead → cap = ceil(20) = 20, excess = 15, write-off = 3,600,000 × 15/4,000 = <strong>₦13,500.00</strong>.</p>
<p><strong>Egg cost.</strong> Day cost ₦318,000 over 3,120 good salable eggs → unit cost = rate(318,000 / 3,120) = ₦101.9231/egg (4dp); total transferred = round2(101.9231 × 3,120) = <strong>₦317,990.40</strong>. Six cracked/spoiled eggs&rsquo; share stays in the P&amp;L.</p>
`)}

## 11.6 Depreciation — straight line

${formula('Fixed-asset depreciation — src/services/depreciation-engine.ts · chargeForMonth()', `
depreciableBase = acquisitionCostNgn − impairmentNgn
monthly         = depreciableBase / usefulLifeMonths
elapsed months  = months from purchaseDate to the target month (acquisition month = month 1)
skip if: DISPOSED · NO_USEFUL_LIFE · NOT_YET_IN_SERVICE · FULLY_DEPRECIATED (elapsed ≥ life or remaining ≤ 0)

charge = min( monthly, depreciableBase − accumulatedDepreciationNgn )   (2dp HALF_UP)
accumulatedAfter   = accumulated + charge
netBookValueAfter  = cost − accumulatedAfter − impairment

  Dr 5310 DEPRECIATION / Cr 1690 ACCUMULATED DEPRECIATION
  (fixed_asset_id, period_month) is UNIQUE → a month is never charged twice
`)} 

${worked('Worked example — one month of depreciation', `
<p>A machine costs ₦12,000,000, residual value ₦1,200,000, useful life 120 months (10 years). During year 3 it carries impairment ₦400,000.</p>

${table(
  ['Step', 'Arithmetic', 'Result'],
  [
    ['Depreciable base', '12,000,000 − 400,000', '₦11,600,000'],
    ['Monthly charge', '11,600,000 ÷ 120', '₦96,666.67'],
    ['After 24 months accumulated', '96,666.67 × 24', '₦2,320,000.08'],
    ['NBV after 24 months', '12,000,000 − 2,320,000.08 − 400,000', '₦9,279,999.92'],
  ],
)}

<p>Journal each month: <em>Dr 5310 Depreciation ₦96,666.67 / Cr 1690 Accumulated depreciation ₦96,666.67</em>. Re-running the same month posts nothing — the unique [[(asset, month)]] key prevents a double charge.</p>
`)}

## 11.7 Imprest — the petty-cash float

${formula('Imprest position — src/services/imprest-engine.ts · computeImprestPosition()', `
availableNgn = disbursed + adjustment − repaid − expenses
utilisedPct  = (repaid + expenses − adjustment) / disbursed × 100     (2dp; 0 if disbursed = 0)
overspent    = availableNgn.isNegative()
`)} 

## 11.8 Receivables, payables and aging

${formula('Receivables — src/services/receivables-payables-engine.ts · computeReceivables()', `
An A/R position per PO = approved/completed total (in NGN at closing FX)
                        − receipts (translated to the PO currency at each
                          receipt's own recorded fxRateAtReceipt)
PENDING (draft) POs are NOT receivables — returned separately as poPipeline.

receiptsInPoCurrency(receipts, poCurrency):
  if receipt.currency == poCurrency:  + amount
  else:  poCurrency == 'USD' ? amount / fxRate : amount × fxRate
    (throws INVALID_HISTORICAL_FX_RATE if fx ≤ 0)

ageBucketOf(ageDays):
  ≤ 0   → CURRENT
  ≤ 30  → DAYS_1_30
  ≤ 60  → DAYS_31_60
  ≤ 90  → DAYS_61_90
  else  → DAYS_90_PLUS
`)} 

${formula('Payables and commercial controls — commercial-controls.ts', `
contractTotal(qtyKg, unitPrice, freight):
  unit       = unitPrice to 4dp HALF_UP
  subtotal   = qtyKg × unit to 2dp HALF_UP
  total      = (subtotal + freight to 2dp) to 2dp

paymentState(paid, total):   UNPAID (paid ≤ 0) · PARTIALLY_PAID · PAID (paid ≥ total)
payableState(settled, obligation): SETTLED (≥) · PARTIALLY_SETTLED (>) · OUTSTANDING

Corporate payable position = principalNgn + markupNgn − settlements (to endDate)
  split into: current · overdue (past due date) · maturing within 30 days
`)} 

${worked('Worked example — a receivable in USD, aged', `
<p>A USD PO of 22,000 kg × USD 2.05 = USD 45,100 plus freight USD 900 → contract total USD 46,000. A receipt of USD 20,000 arrives; the closing rate is ₦1,500.0000/USD. The PO date is 45 days before the reporting date.</p>

${table(
  ['Line', 'Arithmetic', 'Result'],
  [
    ['Contract total (USD)', '45,100 + 900', 'USD 46,000.00'],
    ['Outstanding (USD)', '46,000 − 20,000', 'USD 26,000.00'],
    ['Outstanding (₦ at closing)', '26,000 × 1,500.0000', '₦39,000,000.00'],
    ['Age bucket', '45 days', '31–60 Days'],
    ['Payment state', 'paid 20,000 < 46,000', 'PARTIALLY_PAID'],
  ],
)}
`)}

## 11.9 Payroll — Nigerian statutory arithmetic

${formula('Payroll — src/services/hr/payroll-calculator.ts · computePayslip()', `
gross            = basic + housing + transport + otherAllowances + overtime + pieceRate
qualifyingEmol.  = basic + housing + transport
pensionEmployee  = 8%  × qualifyingEmolument
pensionEmployer  = 10% × qualifyingEmolument
nhf              = 2.5% × basic
nsitf            = 1%  × gross
itf              = 1%  × gross
rentReliefAnnual = min(basic × 12 × 20%, ₦500,000)
taxableMonthly   = gross − pensionEmployee − nhf
annualTaxable    = taxableMonthly × 12 − rentReliefAnnual
payeMonthly      = computePayeMonthly(annualTaxable / 12, bands)
totalDeductions  = paye + pensionEmployee + nhf + loanRepayment + otherDeductions
netPay           = gross − totalDeductions
employerCost     = gross + pensionEmployer + nsitf + itf

computePayeAnnual(annualTaxable, bands) walks the bands in order:
  slice = min(remaining, bandWidth);  tax = slice × bandRate%;  remaining −= slice
`)} 

${worked('Worked example — the golden payslip', `
<p>basic 400,000 · housing 100,000 · transport 50,000 · other 20,000 · loan 30,000 · other ded. 5,000.</p>

${table(
  ['Result', 'Value'],
  [
    ['Gross', '₦570,000.00'],
    ['Taxable monthly', '₦516,000.00'],
    ['PAYE (annual)', '₦814,560.00'],
    ['PAYE (monthly)', '₦67,880.00'],
    ['Total deductions', '₦156,880.00'],
    ['**Net pay**', '**₦413,120.00**'],
    ['**Employer cost**', '**₦636,400.00**'],
  ],
)}

<p>Pinned cases: payeAnnual(800,000)=0 · (1,200,000)=60,000 · (5,000,000)=690,000 · (60,000,000)=12,930,000; computePayeMonthly(500,000)=72,500.</p>
`)}

## 11.10 Stock reconciliation and the mass balance

${formula('Reconciliation delta — src/services/stock-reconciliation-engine.ts', `
computeReconciliationDelta(countedKg, systemOnHandKg):
  deltaKg = countedKg − systemOnHandKg        (posted as adjustment_qty_kg)
  counted > book → gain (positive adjustment)
  counted < book → loss (negative adjustment)

validateCountedKg: rejects negative / non-finite counts
the posted adjustment flows into the RAW availability check and the inventory valuation
`)} 

${callout('tip', `<span class="callout-title">Every formula here has a guardrail twin</span>
<p>Where a formula can produce a result that would break an invariant — a negative clean cost, a negative stock balance, an unbalanced journal — the engine raises an <code>AccountingException</code> rather than returning the bad number. The exception codes and their messages are catalogued in Chapter 12.</p>`)}

## 11.11 Formula quick reference

${table(
  ['Formula', 'Engine / function', 'Rounds to'],
  [
    ['rawCost = rawUsedKg × rawAVCO', 'costing-engine · costRun', '2dp'],
    ['conversionAllocated by clean-output share', 'costing-engine · costRun', '2dp'],
    ['netCleanCost = raw + conversion − NRV', 'costing-engine · costRun', '2dp'],
    ['cleanUnitCost = netCleanCost / cleanOutputKg', 'costing-engine · costRun', '2dp'],
    ['dispatchCogs = qtyKg × cleanAVCO', 'costing-engine · dispatchCogs', '2dp'],
    ['contractMargin (revenue, COGS, margin, FOB)', 'costing-engine · contractMargin', 'money 2dp / rate 4dp'],
    ['EV = totalAssets − totalLiabilities', 'valuation-engine', '2dp, ties to 0'],
    ['farmValuation = biological + farmInventories', 'valuation-engine', '2dp'],
    ['realised / unrealised FX gain', 'fx-engine', '2dp'],
    ['normalCap = ceil(opening × cap%)', 'poultry-engine · assessMortality', 'whole birds'],
    ['abnormalWriteOff = carrying × excess/opening', 'poultry-engine', '2dp'],
    ['layerAmortisation charge', 'poultry-engine · planLayerAmortization', '2dp'],
    ['egg unit cost = dailyCost / goodEggs', 'poultry-engine · transferEggProductionCost', 'rate 4dp'],
    ['depreciation = (cost − impairment) / life', 'depreciation-engine · chargeForMonth', '2dp'],
    ['imprestAvailable = disbursed + adj − repaid − expenses', 'imprest-engine', '2dp'],
    ['ageBucketOf(ageDays)', 'receivables-payables-engine', '—'],
    ['paye via band walk + rent relief', 'payroll-calculator', '2dp'],
  ],
)}
`;
}
