import { callout, fig, formula, table, worked } from '../md';

export default function ch08(): string {
  return `
# <span class="chnum">Chapter 8</span>Poultry Operations & The CFO Farm House

<p class="lede">The poultry division is a business inside the business: its own workspace of nine pages, its own chart of accounts, its own IAS 41 biological-asset arithmetic, and its own site-scoped operator. This chapter follows a flock from day-old chick to point of lay, through the daily pen log and the egg room, to the farm gate sale — and then to the CFO Farm House, where the whole division is consolidated onto one page.</p>

## 8.1 The farm workspace

The Farm Manager&rsquo;s entire workspace is the *Poultry Farm* section: nine pages, nothing else. The supervisor and the CFO see the same nine pages inside a wider rail. The workspace is deliberately small and ordered the way a farm day runs — the hub first, then the flock, the pen log, the eggs, the store, the health book, the gate and the cash.

${fig('farm-hub', 'The Farm Hub at [[/farm]] — the biosecurity command center. Live bird counts, today&rsquo;s production, mortality and alerts are the first things a farm manager sees each morning.', { num: '8.1' })}

${table(
  ['Page', 'Route', 'What it is for'],
  [
    ['Farm Hub', '[[/farm]]', 'The day&rsquo;s snapshot: birds, eggs, mortality, alerts'],
    ['Flock Batches', '[[/farm/flocks]]', 'Every flock — day-old chick, pullet, layer, broiler — with its lifecycle state and carrying value'],
    ['Daily Pen Logs', '[[/farm/daily-logs]]', 'Daily feed, mortality, live weight and culls per pen'],
    ['Egg Collections', '[[/farm/eggs]]', 'The 5-grade crate matrix of eggs collected each day'],
    ['Feed &amp; Vet Store', '[[/farm/feed-vet]]', 'Feed and veterinary stock at moving-average cost'],
    ['Health &amp; Biosecurity', '[[/farm/health]]', 'Vaccinations, treatments, withdrawal windows and biosecurity'],
    ['Farm Gate Sales', '[[/farm/sales]]', 'Egg crates and live birds sold at the gate, with invoice and waybill'],
    ['Farm Expenses', '[[/farm/expenses]]', 'Site-attributed farm costs'],
    ['Daily Report', '[[/farm/daily-report]]', 'The farm&rsquo;s daily report pack'],
  ],
)}

## 8.2 Flock batches and the biological-asset lifecycle

A flock batch at [[/farm/flocks]] is a group of birds that moves through states. Each state has its own carrying account, and the movement between them is a journal entry, not an adjustment.

${fig('farm-flocks', 'Flock Batches at [[/farm/flocks]] — each flock with its house, its live-bird count, its age and its lifecycle state.', { num: '8.2' })}

${formula('The flock lifecycle and its carrying accounts', `
DAY-OLD CHICK → BROODING / GROWING   ──▶  carry in 1550 BIOLOGICAL_GROWING
   ↓  feed + vet capitalised:  Dr 1550 / Cr 1440 (feed) + Cr 1450 (vet)
POINT OF LAY   ──transfer──▶  carry in 1560 BIOLOGICAL_LAYER
   ↓  monthly amortisation:  Dr 5130 FARM_COGS / Cr 1569 ACCUM_AMORTIZATION
LAYING FLOCK   ──daily egg cost──▶  Dr 1470 EGG_ROOM / Cr 5130 FARM_COGS
   ↓  normal mortality absorbed by survivors; abnormal mortality → 5140
BROILER / SOLD / CULLED → leaves the biological asset
`)} 

${table(
  ['GL', 'Account', 'What it holds'],
  [
    ['[[1550]]', 'Biological assets — growing', 'Feed and vet capitalised into growing birds'],
    ['[[1560]]', 'Biological assets — layer', 'Laying flocks at carrying value'],
    ['[[1569]]', 'Accumulated flock amortization', 'The contra-asset that brings the layer down to its residual over its laying months'],
    ['[[5130]]', 'Poultry feed / vet / amortization COGS', 'The operating cost of the flock and the release of egg cost'],
    ['[[5140]]', 'Abnormal mortality loss', 'Birds lost above the normal daily tolerance, written off'],
    ['[[1470]]', 'Egg room inventory (IAS 2)', 'Eggs at their egg-production cost until sold'],
    ['[[4130 / 4140]]', 'Egg revenue / bird &amp; manure revenue', 'Farm gate sales of eggs (4130) and of birds, spent layers and manure (4140)'],
    ['[[1110 / 1120 / 2110]]', 'Farm cash / receivable / payable', 'The farm&rsquo;s own cash, credit and trade balances'],
    ['[[6120]]', 'Farm overhead', 'The division&rsquo;s overhead'],
  ],
)}

## 8.3 The daily pen log

The pen log at [[/farm/daily-logs]] is the daily record per pen: feed consumed, mortality, culls, live weight. It is the source of every farm metric — FCR, hen-day production, mortality percentage, feed runway — and the trigger for abnormal-mortality write-offs.

${fig('farm-daily-logs', 'Daily Pen Logs at [[/farm/daily-logs]] — feed, mortality, culls and live weight recorded pen by pen, each day.', { num: '8.3' })}

### Mortality — normal versus abnormal

Not every dead bird is a loss event. The system allows a **daily normal mortality cap**, expressed as a percentage of opening live birds. Birds up to the cap are absorbed by the survivors (the same carrying value spread over fewer heads); birds above it are abnormal and written off.

${formula('Mortality assessment — src/services/poultry-engine.ts', `
normalCapBirds   = ceil(openingBirds × dailyNormalMortalityCapPct / 100)
excessDeadBirds  = max(0, mortalityCount − normalCapBirds)
isAbnormal       = excessDeadBirds > 0
mortalityPct     = mortalityCount / openingBirds × 100      (2dp)
closingBirds     = openingBirds − mortalityCount − culledCount

abnormalWriteOff = excessDeadBirds / openingBirds × carryingBiologicalValueNgn   (round2)
  Dr 5140 Abnormal mortality loss
  Cr 1560 / 1550 Biological asset
`)} 

${worked('Worked example — a 0.50% daily tolerance on 4,000 birds', `
<p>A layer flock opens the day with <strong>4,000 live birds</strong> carried at <strong>₦3,600,000</strong>; the site&rsquo;s normal daily mortality tolerance is <strong>0.50%</strong>. Ten birds are found dead.</p>

${table(
  ['Step', 'Arithmetic', 'Result'],
  [
    ['Normal cap (birds)', 'ceil(4,000 × 0.50%) = ceil(20)', '20 birds'],
    ['Excess dead birds', 'max(0, 10 − 20)', '0 — all normal'],
    ['Mortality %', '10 ÷ 4,000 × 100', '0.25%'],
    ['Abnormal write-off', '0 / 4,000 × ₦3,600,000', '₦0.00'],
    ['Carrying value per bird after', '₦3,600,000 ÷ 3,990', '₦902.26/bird'],
  ],
)}

<p>Now suppose <strong>35 birds</strong> die (0.875%). The cap is still 20, so <em>excessDeadBirds = 15</em>. The write-off is 15 / 4,000 × ₦3,600,000 = <strong>₦13,500.00</strong>, booked <em>Dr 5140 Abnormal mortality loss / Cr 1560 Biological asset</em>. The remaining 3,965 birds carry ₦3,586,500, i.e. ₦904.54 each — the survivors absorb the 20 normal deaths.</p>
`)}

${callout('warn', `<span class="callout-title">Abnormal mortality needs a second signature</span>
<p>The Farm Manager records the pen log but holds no [[farm.approve]]. An abnormal-mortality write-off therefore routes to the CFO or Director for approval. That is deliberate: a write-off relieves the biological asset, and the person who counts the birds should not be the only person who values the loss.</p>`)}

## 8.4 Egg collections — the five-grade crate matrix

Eggs are collected and graded every day at [[/farm/eggs]]. There are five grades — [[JUMBO_LARGE]], [[MEDIUM]], [[SMALL_PULLET]], [[CRACKED]], [[BROKEN_SPOILED]] — counted into a **crate matrix**. A crate is 30 eggs; the system stores canonical individual eggs and displays crates plus loose.

${fig('farm-eggs', 'Egg Collections at [[/farm/eggs]] — the 5-grade crate matrix. Each grade is counted in crates (30 eggs) and loose eggs, and the day&rsquo;s total is shown both ways.', { num: '8.4' })}

${formula('Egg counting — src/services/poultry-engine.ts', `
EGGS_PER_CRATE = 30

eggsToCrates(n):   crates = floor(n / 30);  loose = n mod 30
                   label  = "crates + loose"
cratesToEggs(c, l):  c × 30 + l

eggLineTotal(crates, loose, pricePerEgg) = round2(cratesToEggs × pricePerEgg)

henDayProductionPct(totalEggsCollected, openingLiveHens)
                 = totalEggsCollected / openingLiveHens × 100     (2dp)
`)} 

${worked('Worked example — a day&rsquo;s egg collection and its cost', `
<p>A house of <strong>3,965</strong> live hens collects <strong>3,180</strong> eggs, graded as: Jumbo/Large 2,520; Medium 480; Small/Pullet 120; Cracked 45; Broken/Spoiled 15. The day&rsquo;s laying cost is <strong>₦318,000</strong>, spread over the <strong>good salable</strong> eggs — the first three grades, <strong>3,120</strong> eggs.</p>

${table(
  ['Step', 'Arithmetic', 'Result'],
  [
    ['Good salable eggs', '2,520 + 480 + 120', '3,120 eggs'],
    ['Display', 'floor(3,120 / 30)', '104 crates'],
    ['Hen-day production', '3,180 ÷ 3,965 × 100', '80.20%'],
    ['Egg unit cost', '₦318,000 ÷ 3,120', '₦101.92 / egg (4dp rate)'],
    ['Transferred to egg room', '3,120 × ₦101.92', '₦317,990.40'],
    ['Charged straight to P&amp;L', 'Cracked + Broken = 60 eggs', 'No transfer — cost stays in 5130'],
  ],
)}

<p>The journal is <em>Dr 1470 Egg room ₦317,990.40 / Cr 5130 Farm COGS ₦317,990.40</em>. Note the transferred amount is 3,120 × the <strong>rounded</strong> unit cost, not the original ₦318,000 — because the egg room must carry exactly what the unit cost says it carries, to the kobo. The ₦9.60 difference is the rounding of the per-egg rate, and it stays in the P&amp;L.</p>
`)}

${formula('Egg production cost transfer — the exact rule', `
unitCostPerEgg = rate(dailyLayingCostNgn / goodSalableEggs)     // 4dp
totalTransferred = round2(unitCostPerEgg × goodSalableEggs)
    Dr 1470 EGG_ROOM / Cr 5130 FARM_COGS

if goodSalableEggs == 0 or dailyCost <= 0:
    nothing transferred; the day's cost is charged to P&L (chargedToPnl = true)
`)} 

## 8.5 The layer-flock monthly amortisation

A laying flock&rsquo;s capitalised cost is written down over its expected laying months, but never below a residual floor per bird. The plan is computed by [[planLayerAmortization]].

${formula('Layer amortisation — src/services/poultry-engine.ts', `
residualFloor      = liveBirds × residualValuePerBird
carryingNow        = capitalizedPointOfLayTotal − accumulatedAmortization
maxRemaining       = max(0, carryingNow − residualFloor)
straightLine       = max(0, capitalizedTotal − residualFloor) / expectedLayingMonths
charge             = min(maxRemaining, straightLine)
if carryingNow − charge < residualFloor:
    charge = max(0, carryingNow − residualFloor)     // floored
    flooredAtResidual = true
carryingValueAfter = carryingNow − charge

  Dr 5130 FARM_COGS / Cr 1569 ACCUM_AMORTIZATION       (charge > 0)
`)} 

${worked('Worked example — amortising a point-of-lay flock', `
<p>A flock transferred to layer at <strong>₦10,800,000</strong> point-of-lay cost, <strong>4,000 live birds</strong>, residual <strong>₦200/bird</strong>, expected laying life <strong>14 months</strong>, no amortisation yet.</p>

${table(
  ['Step', 'Arithmetic', 'Result'],
  [
    ['Residual floor', '4,000 × ₦200', '₦800,000'],
    ['Amortisable base', '₦10,800,000 − ₦800,000', '₦10,000,000'],
    ['Straight line', '₦10,000,000 ÷ 14', '₦714,285.71 / month'],
    ['Charge this month', 'min(₦10,000,000, ₦714,285.71)', '₦714,285.71'],
    ['Carrying after', '₦10,800,000 − ₦714,285.71', '₦10,085,714.29'],
  ],
)}

<p>Month on month the charge repeats until the carrying value reaches the ₦800,000 floor, at which point the flock is fully amortised and no further charge is raised.</p>
`)}

## 8.6 Feed &amp; vet store, health and biosecurity

The Feed &amp; Vet Store at [[/farm/feed-vet]] holds feed and veterinary supplies at moving-average cost. When feed or vet drugs are consumed by a growing flock, their cost is capitalised into the biological asset (1550); when consumed by a laying flock, it becomes part of the daily laying cost.

${fig('farm-feed-vet', 'Feed &amp; Vet Store at [[/farm/feed-vet]] — feed and veterinary stock, with quantities on hand and their moving-average cost.', { num: '8.5' })}

${fig('farm-health', 'Health &amp; Biosecurity at [[/farm/health]] — vaccinations, treatments, withdrawal windows and biosecurity records.', { num: '8.6' })}

${formula('Feed and vet capitalisation into the growing flock', `
totalCapitalised = feedCostNgn + vetCostNgn
  Dr 1550 BIOLOGICAL_GROWING   (totalCapitalised)
  Cr 1440 FEED_STORE           (feedCostNgn)
  Cr 1450 VET_STORE            (vetCostNgn)
`)} 

### The withdrawal lock

When a flock is treated with a veterinary product that has a withdrawal period, the system sets a **withdrawal-until date**. No birds or eggs from that flock should be sold before it passes. The lock can be extended but not shortened below the existing date.

${formula('Withdrawal window', `
withdrawalUntilDate = latest date the flock is locked until
extendWithdrawalWindow: extended = true only if the new date is later
checkWithdrawalLock: a sale before withdrawalUntilDate is refused / flagged
`)} 

### The farm&rsquo;s own KPIs

The engine computes the operating ratios a farm manager is judged on:

${table(
  ['Metric', 'Formula', 'What good looks like'],
  [
    ['Broiler FCR', '[[feedConsumedKg / liveweightGainedKg]] (2dp)', 'Lower is better — less feed per kg of bird'],
    ['Layer feed per crate', '[[feedConsumedKg / cratesProduced]] (2dp)', 'Kg of feed for every 30-egg crate'],
    ['Feed cost per crate', '[[feedCostNgn / cratesProduced]] (2dp)', 'The feed cost of one crate'],
    ['Hen-day production %', '[[totalEggsCollected / openingLiveHens × 100]]', 'Close to 100% at peak lay; falls toward end of cycle'],
    ['Feed runway (days)', '[[floor(feedOnHandKg / avgDailyConsumptionKg)]]', 'How many days of feed remain; null when consumption is zero'],
  ],
)}

${callout('tip', `<span class="callout-title">Watch the feed runway, not the bag count</span>
<p>Feed runway in <em>days</em> is the number that matters: a store holding 4,000 kg is comfortable at 500 kg/day (8 days) and alarming at 2,000 kg/day (2 days). The engine returns <code>null</code> rather than infinity when nothing is being consumed, so a stalled flock is not mistaken for an infinite supply.</p>`)}

## 8.7 Farm gate sales and expenses

Eggs and live birds are sold at the gate at [[/farm/sales]], and a farm gate sale prints its own invoice and waybill. Farm costs that belong to the site are recorded at [[/farm/expenses]].

${fig('farm-sales', 'Farm Gate Sales at [[/farm/sales]] — egg crates and live birds sold at the gate. Revenue is booked to egg revenue (4130) or **bird &amp; manure revenue** (4140) — the account covers live birds, spent layers and manure — and the sale can print an invoice and waybill.', { num: '8.7' })}

${fig('farm-expenses', 'Farm Expenses at [[/farm/expenses]] — costs attributed to the site. These feed the farm&rsquo;s overhead and the CFO Farm House pack.', { num: '8.8' })}

## 8.8 The farm daily report

The farm&rsquo;s daily report pack at [[/farm/daily-report]] gathers the day&rsquo;s birds, eggs, feed, mortality, sales and cost onto one page — the operational record the CFO reads each morning.

${fig('farm-daily-report', 'The Farm Daily Report at [[/farm/daily-report]] — the day&rsquo;s birds, eggs, feed, mortality, sales and cost in one pack.', { num: '8.9' })}

## 8.9 The CFO Farm House

Where the farm pages are operational, [[/finance/farm-house]] is the **financial** consolidation of the whole division, and it is Director/CFO only. It is a five-tab portal that turns the farm&rsquo;s daily records into a financial pack: the same eggs, birds, feed and sales, expressed in cost, margin and carrying value.

${fig('farm-house', 'The CFO Farm House at [[/finance/farm-house]] — the 5-tab portal that consolidates the poultry division onto one financial page.', { num: '8.10' })}

${table(
  ['Farm House view', 'What it consolidates'],
  [
    ['Farm valuation', 'Biological assets (IAS 41) + farm inventories (IAS 2) — the single line that rolls into the enterprise value'],
    ['Production &amp; yield', 'Eggs by grade, hen-day production, FCR, feed conversion'],
    ['Laying cost &amp; egg cost', 'Daily laying cost, egg unit cost, the transfer to egg-room inventory'],
    ['Mortality &amp; biosecurity', 'Normal versus abnormal mortality, write-offs, withdrawal locks'],
    ['Margin &amp; cash', 'Farm gate revenue, farm costs, the division&rsquo;s contribution'],
  ],
)}

${formula('The single farm line that enters the enterprise value', `
farmValuationNgn = biologicalAssetsNgn + farmInventoriesNgn
    biological = growing (1550) + layer (1560) − accum. amortisation (1569)
    inventories = egg room (1470) + feed store (1440) + vet store (1450)
`)} 

${callout('note', `<span class="callout-title">Why the Farm House exists</span>
<p>The farm manager should not have to think about IAS 41 amortisation; the CFO should not have to read nine operational screens to know what the farm is worth. The Farm House sits between them: the farm keeps its nine-page workspace, and the CFO gets one consolidated financial pack that ties to the same numbers in the ledger.</p>`)}

## 8.10 Poultry guardrails at a glance

${table(
  ['Guardrail', 'Where enforced', 'What the user sees'],
  [
    ['No self-approval of write-offs', '[[farm.approve]] absent from the Farm Manager role', 'The write-off routes to the CFO / Director'],
    ['Site scoping', '[[resolveFarmScope]] — a manager sees only its own site', 'Other sites&rsquo; flocks and eggs are not listed'],
    ['Abnormal vs normal mortality', '[[assessMortality]] against the site tolerance', 'Excess birds above the cap are written to 5140'],
    ['Withdrawal lock', '[[checkWithdrawalLock]]', 'A sale before the withdrawal date is refused or flagged'],
    ['Zero-egg day', '[[transferEggProductionCost]] returns [[chargedToPnl: true]]', 'No egg-room transfer; the day&rsquo;s cost stays in P&amp;L'],
    ['Feed runway null', '[[feedRunwayDays]] returns null at zero consumption', 'Shown as undefined, not infinite'],
  ],
)}
`;
}
