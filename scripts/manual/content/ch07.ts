import { callout, fig, formula, table, worked } from '../md';

export default function ch07(): string {
  return `
# <span class="chnum">Chapter 7</span>Treasury, Bank Mandates, Expenses & Payables

<p class="lede">Treasury is where money actually moves: the bank accounts, the rates that translate USD, the mandates that instruct a bank, the petty cash that funds the mill, the investments that sit alongside cash, the fixed assets that carry value, and the payables that must be honoured. Every movement of money in this chapter is signed by two people — a maker and a checker — and lands on the ledger.</p>

## 7.1 Bank accounts

The bank register at [[/treasury/banks]] lists every account the company holds: Naira operational accounts, the USD domiciliary account, and any account used for a specific purpose. Each carries its currency and its current balance; the USD balances are re-valued at the closing FX rate when they appear in the enterprise value.

${fig('banks', 'Bank Accounts at [[/treasury/banks]] — the NGN operational accounts and the USD domiciliary account, each with its currency and balance.', { num: '7.1' })}

${table(
  ['Bank action', 'Permission', 'Notes'],
  [
    ['View accounts', '[[banks.read]]', 'Every treasury role; also feeds the valuation engine&rsquo;s bank-balance component'],
    ['Maintain accounts', '[[banks.write]]', 'Director and CFO only'],
    ['Record a weekly closing balance', '[[banks.write]]', '[[bankClosingSchema]]: bank account, closing balance, week-ending date — this is the bank reconciliation input'],
  ],
)}

## 7.2 FX rates — the rate that values every USD figure

The FX register at [[/treasury/fx-rates]] is the record of the NGN/USD rate by effective date. Every USD amount in the system is converted using a rate drawn from here — the closing rate for valuation, the booked rate for a contract, the receipt rate for a realised settlement. There is no hard-coded exchange rate anywhere in the engine.

${fig('fx-rates', 'FX Rates at [[/treasury/fx-rates]] — the dated NGN/USD register. The closing rate is what the valuation engine uses to re-value USD balances.', { num: '7.2' })}

${formula('FX rate entry and its two consumers', `
fxRateSchema:  rateNgnPerUsd ( ≥ 1 ) · effectiveDate · source

  closingFx   → revalueUsdAtClosing(amountUsd, closingFx)      // valuation of USD balances
  bookedFx    → contract revenue booked at PO date
  receiptFx   → realisedFxGainLoss(amountUsd, bookedFx, receiptFx)
`)} 

${callout('warn', `<span class="callout-title">A stale closing rate is a control alert</span>
<p>If the closing rate was set more than 14 days before the reporting date, the control center raises <code>STALE_CLOSING_FX</code>. The rate is still used — it is the best available — but the alert is telling you the enterprise value is being struck at an old price. Record today&rsquo;s rate before you present the EV as current.</p>`)}

## 7.3 Bank instructions — mandates, and the state machine that governs them

A bank instruction at [[/treasury/bank-instructions]] is a mandate to move money from one of the company&rsquo;s accounts. It is created by the CFO ([[instructions.create]]) and approved by the Director ([[instructions.approve]]); the creator cannot approve their own instruction.

${fig('bank-instructions', 'Bank Instructions at [[/treasury/bank-instructions]] — the mandates register. Each instruction shows its type, beneficiary, amount, currency and its position in the approval-and-settlement state machine.', { num: '7.3' })}

The instruction types are fixed in [[bankInstructionSchema]]:

${table(
  ['Instruction type', 'What it does'],
  [
    ['[[INTERNAL_TRANSFER]]', 'Move money between the company&rsquo;s own accounts'],
    ['[[SUPPLIER_PAYMENT]]', 'Pay a supplier for stock'],
    ['[[CUSTOMER_REFUND]]', 'Return money to a customer'],
    ['[[PAYABLE_SETTLEMENT]]', 'Settle a corporate payable (including Sukuk / investor payables)'],
    ['[[IMPREST_FUNDING]]', 'Top up a petty-cash / imprest account'],
    ['[[FX_PURCHASE]]', 'Buy USD with Naira'],
    ['[[CASH_WITHDRAWAL]]', 'Withdraw cash'],
    ['[[OTHER]]', 'Anything else, with a purpose note'],
  ],
)}

### The instruction state machine

An instruction cannot jump states. It follows one ordered path, and any other move is refused with a message that names the legal next step. This is enforced by [[src/lib/instruction-state.ts]]:

${formula('Bank instruction state machine — src/lib/instruction-state.ts', `
PENDING ──approve──▶ APPROVED ──send──▶ SENT ──process──▶ PROCESSED ──complete──▶ COMPLETED
   │                    │                  │                  │
   └──reject──▶ REJECTED└──cancel──▶ CANCELLED ◀──────────────┘

Transitions:
  PENDING   → APPROVED | REJECTED | CANCELLED
  APPROVED  → SENT     | CANCELLED
  SENT      → PROCESSED| CANCELLED
  PROCESSED → COMPLETED| CANCELLED
  COMPLETED → (terminal)     REJECTED → (terminal)     CANCELLED → (terminal)
`)} 

${table(
  ['Refusal', 'Exact message'],
  [
    ['Moving a terminal instruction', '*“This instruction is &lt;STATUS&gt;, which is final — it cannot be changed.”*'],
    ['An illegal next step', '*“A &lt;FROM&gt; instruction can only move to &lt;allowed list&gt;; &lt;TO&gt; is not a legal next step.”*'],
    ['USD rate sanity', '*“FX rate must be greater than 1 for USD instructions.”* (on create)'],
    ['Self-approval', 'Dual control refuses the creator approving their own instruction (recorded in the audit row)'],
  ],
)}

${fig('tickets', 'A bank instruction can also be routed through the approval-ticket system, where the ticket type [[BANK_INSTRUCTION]] captures the mandate as a governance record (Chapter 3).', { num: '7.4' })}

## 7.4 Imprest and petty cash

The imprest / petty-cash account at [[/treasury/imprest]] funds day-to-day mill and office spending. It is a float: cash is drawn from a bank account into the imprest, spent against expenses, and replenished. Every movement is one of four entry types.

${fig('imprest', 'Imprest / Petty Cash at [[/treasury/imprest]] — the float, its funding, its spend and its replenishment.', { num: '7.5' })}

${table(
  ['Imprest entry', 'Direction', 'Meaning'],
  [
    ['[[FUNDING]]', 'Into the float', 'Cash moved from a bank account to the imprest'],
    ['[[WASTE_SALE_REPAYMENT]]', 'Into the float', 'Proceeds from a waste sale paid back into petty cash'],
    ['[[REPAYMENT_TO_OFFICE]]', 'Out of the float', 'Cash returned from the imprest to the office'],
    ['[[ADJUSTMENT]]', 'Either', 'A correcting entry — signed amount'],
  ],
)}

${formula('The imprest balance', `
imprestBalance =  Σ(FUNDING) + Σ(WASTE_SALE_REPAYMENT) + Σ(ADJUSTMENT)
                 − Σ(REPAYMENT_TO_OFFICE)
`)} 

## 7.5 Investments

The investment register at [[/treasury/investments]] holds placements that sit alongside cash: shares, real estate, bonds, commodities, crypto and other. Each carries a quantity and a price; the current value (quantity × price) is a component of the enterprise value, and a USD investment is re-valued at the closing rate.

${fig('investments', 'Investments at [[/treasury/investments]] — placements with their type, currency, quantity and current value.', { num: '7.6' })}

${formula('Investment current value', `
currentValue = quantity × currentPrice          (in the instrument&rsquo;s currency)
  USD instrument → currentValue × closingFx     (into NGN for the EV build)
`)} 

${table(
  ['Investment action', 'What it does'],
  [
    ['Create', 'Register a new placement with type, currency, quantity and price'],
    ['Update price', 'Record a new current price — this re-values the holding'],
    ['Liquidate', 'Close the placement; proceeds return to the bank and the asset leaves the EV build'],
  ],
)}

## 7.6 Fixed assets

The fixed-asset register at [[/treasury/fixed-assets]] holds the company&rsquo;s property, plant and equipment, carried at cost less accumulated depreciation — the **NBV** that is the first component of the enterprise value.

${fig('fixed-assets', 'The Fixed Asset register at [[/treasury/fixed-assets]] — each asset at cost, with its accumulated depreciation and net book value.', { num: '7.7' })}

${formula('Net book value and straight-line depreciation', `
NBV  = cost − accumulatedDepreciation
annualDepreciation = (cost − residualValue) / usefulLifeYears
`)} 

${callout('note', `<span class="callout-title">NBV is the first line of the EV</span>
<p>The enterprise value opens with fixed assets at NBV. A depreciation entry therefore reduces both the asset and, through the P&amp;L, retained earnings — the identity holds either way because the EV is defined as total assets less total liabilities.</p>`)}

## 7.7 Expenses — the daily factory and admin workspace

The expenses workspace at [[/finance/expenses]] is the batch daily-cost surface: factory costs, administrative costs, logistics and selling costs are recorded here and post to their cost buckets. It is one of the busiest screens in the system — thousands of rows accumulate over a season.

${fig('expenses', 'Expenses at [[/finance/expenses]] — the batch daily factory and admin workspace. Each expense carries its date, category, amount and the cost bucket it posts to.', { num: '7.8' })}

${table(
  ['Expense field', 'Meaning'],
  [
    ['Date', 'The business date of the expense'],
    ['Category', 'The expense category (managed via [[createExpenseCategoryAction]])'],
    ['Amount (₦)', 'The Naira cost'],
    ['Bucket', 'The cost bucket the expense posts to — driving where it lands on the P&amp;L'],
    ['Description', 'Free-text detail'],
  ],
)}

${callout('tip', `<span class="callout-title">Expense approval is separate from capture</span>
<p>Operations and Farm staff can <strong>capture</strong> expenses ([[expenses.capture]]); only the HOD, CFO or Director can <strong>approve</strong> them ([[expenses.approve]]). An expense that has been captured but not approved sits as a pending item and has not yet hit the cost buckets.</p>`)}

## 7.8 Payables and Sukuk

The payables register at [[/finance/payables]] holds what the company owes outside of trade creditors — corporate payables and the investor Sukuk. These are the **total payables** line of the balance sheet, and they are subtracted in the enterprise-value build.

${fig('finance-payables', 'Payables &amp; Sukuk at [[/finance/payables]] — corporate payables and investor Sukuk, each with its outstanding balance and settlement state.', { num: '7.9' })}

${table(
  ['Payable action', 'Permission', 'What it does'],
  [
    ['Create payable', '[[payables.write]]', 'Register an amount owed, with its terms and due date'],
    ['Settle payable', '[[payables.write]] / [[settlements.capture]]', 'Record a settlement — usually funded by a [[PAYABLE_SETTLEMENT]] bank instruction'],
  ],
)}

## 7.9 Fiscal periods — the lock that protects a reported month

The Fiscal Periods register at [[/finance/periods]] controls which dates the ledger will accept. An **open** period accepts postings; a **closed** period refuses them — enforced by a database trigger ([[enforce_open_fiscal_period]]) and bounded by [[chk_fiscal_period_bounds]]. The current open period is shown on the control-center pill.

${fig('periods', 'Fiscal Periods at [[/finance/periods]] — the close register. The open period is the one that accepts postings; closing it locks every date inside it.', { num: '7.10' })}

${table(
  ['Period state', 'Posting allowed?', 'How it changes'],
  [
    ['Open', 'Yes', 'Set when a period is opened for the season'],
    ['Closed', 'No — trigger raises [[enforce_open_fiscal_period]]', 'Closed at period close (Chapter 9) after the books are reviewed'],
  ],
)}

${callout('danger', `<span class="callout-title">A closed period is a hard stop</span>
<p>Attempting to post a journal entry dated inside a closed period fails at the database. This is not a bug to work around — it is the protection that stops a late adjustment from rewriting a month that has already been reported to the Director and the investors. If a genuine correction is needed for a closed period, the correct route is to open the right period through the proper close/reopen workflow (Chapter 9), not to back-date into the closed one.</p>`)}

## 7.10 A worked treasury cycle — supplier payment end to end

${worked('From stock received to supplier paid', `
<p><strong>1. Stock arrives.</strong> A stock purchase of 5,000 kg at ₦1,150/kg is captured by Operations and approved by the HOD (Chapter 5). The raw warehouse now holds 5,000 kg; a trade creditor of ₦5,750,000 is recognised.</p>
<p><strong>2. The CFO raises a mandate.</strong> The CFO creates a bank instruction, type <code>SUPPLIER_PAYMENT</code>, ₦5,750,000, from the Naira operational account, beneficiary the supplier. It is <code>PENDING</code> and referenced <code>INST-…</code>.</p>
<p><strong>3. The Director approves.</strong> Not the CFO — dual control. <code>PENDING → APPROVED</code>. The audit row records the approver and the transition.</p>
<p><strong>4. The bank is instructed and the payment settles.</strong> <code>APPROVED → SENT → PROCESSED → COMPLETED</code>. Only forward moves are legal; the instruction cannot be edited back to <code>APPROVED</code> once <code>COMPLETED</code>.</p>
<p><strong>5. The ledger updates.</strong> Dr Trade Creditors ₦5,750,000 / Cr Bank ₦5,750,000. The trade-creditor balance falls; the bank balance falls; total liabilities fall; the enterprise value is unchanged in the identity because assets (bank) and liabilities (creditors) both fell by the same ₦5,750,000.</p>

${table(
  ['After the cycle', 'Movement', 'EV effect'],
  [
    ['Bank (asset)', '− ₦5,750,000', ''],
    ['Trade creditors (liability)', '− ₦5,750,000', ''],
    ['**Enterprise value**', '**− ₦5,750,000 − (− ₦5,750,000) = 0**', '**Unchanged**'],
  ],
)}
`)}

${callout('note', `<span class="callout-title">Why paying a creditor does not move the EV</span>
<p>Paying a supplier reduces an asset (cash) and a liability (creditors) by the same amount, so assets minus liabilities is unchanged. The EV only moves when the company <em>earns</em> (revenue above cost) or <em>loses</em> value (write-offs, depreciation of an asset without a matching expense, or an FX movement on a USD balance). That is exactly why the control center reports the EV bridge as a set of additive steps — each one is either a real change in value or a wash.</p>`)}

## 7.11 Treasury guardrails at a glance

${table(
  ['Guardrail', 'Where enforced', 'What the user sees'],
  [
    ['Maker ≠ checker on instructions', '[[decideBankInstructionAction]] (dual control)', 'Approval refused / flagged for the creator'],
    ['Ordered instruction state machine', '[[checkInstructionTransition]]', 'A message naming the legal next steps'],
    ['USD FX sanity', '[[createBankInstructionAction]]', '*“FX rate must be greater than 1 for USD instructions.”*'],
    ['Closed fiscal period', 'Database trigger', '[[enforce_open_fiscal_period]] exception on posting'],
    ['Stale closing FX', 'Control-center exception grid', '[[STALE_CLOSING_FX]] warning with the rate and its age'],
    ['Last active Director', '[[toggleUserActiveAction]]', 'Refusal to deactivate the final active Director'],
  ],
)}
`;
}
