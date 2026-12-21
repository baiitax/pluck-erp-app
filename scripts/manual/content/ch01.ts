import { callout, fig, formula, table } from '../md';

export default function ch01(): string {
  return `
# <span class="chnum">Chapter 1</span>System Overview & The Operating Model

<p class="lede">The Pluck Agro ERP is a single Next.js application that runs four businesses on one ledger: gum arabic procurement and milling, the export desk, the poultry division, and the corporate treasury that funds them. This chapter explains how those four businesses share one database and one chart of accounts, how a role is routed to its own workspace, and how to find anything in the system in under ten seconds.</p>

## 1.1 What the system is

The ERP is one application, not a suite of stitched-together tools. Every screen reads and writes the same PostgreSQL database through Prisma, and every business event — a weighbridge receipt, a cleaning run, a dispatch, a farm gate sale, a payslip — ultimately resolves to a journal entry against a single chart of accounts. That design is the reason the Executive Dashboard, the CFO Control Center, the management report and the closing-year pack can never disagree about what the company is worth: they are all reading the same ledger.

Behind the screens sit four engines, each transcribed into Chapter 11:

${table(
  ['Engine', 'Source', 'What it owns'],
  [
    ['Costing', '[[src/services/costing-engine.ts]]', 'IAS 2 raw/clean/waste AVCO, conversion allocation, by-product NRV credit, mass balance'],
    ['Valuation', '[[src/services/valuation-engine.ts]]', 'Asset-backed enterprise value and its eight-component bridge'],
    ['Poultry', '[[src/services/poultry-engine.ts]]', 'Biological-asset capitalisation, layer-flock amortisation, egg-cost transfer, biosecurity'],
    ['Payroll', '[[src/services/hr/payroll-calculator.ts]]', 'Nigeria Tax Act 2025 statutory arithmetic — pension, NHF, NSITF, ITF, PAYE bands'],
  ],
)}

## 1.2 The five divisions and how they flow

Work enters the system in one place and travels a fixed path. Nothing skips a step: stock cannot become clean gum without a cleaning run, a cleaning run cannot post without a mass balance, and a sales order cannot dispatch without an approved customer and a costed clean lot.

<div class="formula">
<div class="formula-title">The operating chain — raw gum to export cash</div>
<pre><code>SUPPLIER (61 vendors)
   ↓  stock purchase · weighbridge gross/tare KG · supplier advance
RAW WAREHOUSE  ──approx. 8 grades──▶  DAILY CLEANING RUN (raw KG in → clean + by-products out)
   ↓  HOD approval · mass balance must tie
CLEAN WAREHOUSE  ──▶  GRADE TRANSFER  ──▶  COSTED CLEAN LOT (AVCO/KG)
   ↓  customer PO (approved) · unit price · Incoterm
DISPATCH  ──▶  4-DOC EXPORT DOSSIER (invoice · packing list · waybill · permit)
   ↓  customer payment · realised FX
CASH  ──▶  TREASURY  ──▶  GL / IAS 2 income statement  ──▶  ENTERPRISE VALUE</code></pre>
</div>

The poultry division runs a parallel chain through the same supplier book and the same chart of accounts, but its own operational workspace:

<div class="formula">
<div class="formula-title">The poultry chain — bird to egg to cash</div>
<pre><code>FLOCK BATCH (day-old chick · pullet · layer · broiler)
   ↓  daily pen log: feed KG · mortality · live weight
BIOLOGICAL ASSET (IAS 41)  ──growing costs capitalised──▶  POINT OF LAY
   ↓  transfer at point of lay · expected laying months
LAYING FLOCK  ──monthly amortisation──▶  DAILY EGG COST  ──▶  EGG ROOM INVENTORY (IAS 2)
   ↓  5-grade crate matrix · hen-day production %
FARM GATE SALE  ──▶  CASH  ──▶  GL  ──▶  CFO FARM HOUSE (5-tab pack)</code></pre>
</div>

The two chains meet at the corporate ledger. A kilogram of clean gum and a crate of eggs are both inventory until they are sold; both become cost of sales at the moment of dispatch, and both roll into the asset-backed enterprise value on the CFO Control Center.

## 1.3 The application shell

Every authenticated page wears the same shell: a left rail carrying the role's navigation, a top bar with the command palette, the portal toggle, the FX badge, the fiscal-period pill and the user menu, and a main canvas. The Director's view — the widest surface in the system — is shown below; the sidebar is filtered to what the role may actually open, so the rail you see for a Farm Manager is not this one.

${fig('shell-director-dashboard', 'The application shell as the Director sees it on sign-in. The sidebar is the full Executive Analytics surface; the top bar carries the command-palette hint, the Executive&nbsp;Control portal toggle, the live NGN/USD badge and the open fiscal period (Main Season 2026/27).', { num: '1.1' })}

### The top bar, left to right

${table(
  ['Control', 'What it does', 'Who uses it most'],
  [
    ['Command palette ([[⌘K]] / [[Ctrl K]])', 'Jumps to any page the role can open by typing its name', 'Everyone'],
    ['Portal toggle', 'Switches the shell between Executive Control, Accounting &amp; Recon and HR &amp; Payroll', 'Director, CFO'],
    ['FX badge ([[USD/NGN]])', 'Shows the current closing rate and its age against the reporting date', 'CFO, Director'],
    ['Period pill', 'Shows the open fiscal period; click to jump to the Fiscal Periods register', 'CFO, Accountant'],
    ['My HR', 'One click to the signed-in user&rsquo;s own self-service record at [[/my-hr]]', 'Everyone'],
    ['Sign out', 'Ends the session', 'Everyone'],
  ],
)}

${fig('shell-command-palette', 'The command palette. Typing a page name — “stock”, “payroll”, “bank” — filters to the pages the signed-in role is allowed to open, so it can never route a user at a screen the proxy would refuse.', { num: '1.2' })}

${fig('shell-portal-toggle', 'The portal toggle, open. Executive Control and Accounting &amp; Recon are two lenses on the same workspace for roles that hold both; the HR &amp; Payroll portal is the third.', { num: '1.3' })}

${fig('shell-collapsed-rail', 'The same shell with the sidebar collapsed to a 72-pixel icon rail. The collapse state persists per browser, so an operator who works on a small screen keeps the extra canvas width.', { num: '1.4' })}

## 1.4 The navigation model and where each role lands

The sidebar is not a static list — it is computed. [[visibleNavigation(role)]] reads the section and item definitions in [[src/lib/nav.ts]], then applies three filters in order: the role must hold the item&rsquo;s **permission** ([[can(role, permission)]]); the item, if it names a **role list**, must include the role; and the route policy ([[canRoleAccessPath]]) must actually let the role open the resulting path. An item that would bounce at the proxy is never drawn.

A consequence worth internalising: **three roles have a single-section workspace**. The Farm Manager sees only *Poultry Farm*, the Accountant only *Accounting &amp; GL*, and the HR Manager only *HR &amp; Payroll*. Everything else in the rail belongs to the Director, CFO, HOD and Operations staff.

${table(
  ['Section', 'Items', 'Visible to'],
  [
    ['Executive Analytics', 'Executive Dashboard · Farm Records · CFO Control Center · Stock &amp; Milling · Liquidity · Management Report · Closing Year Pack', 'Director, CFO (Stock &amp; Milling: any role with [[stock.read]])'],
    ['Procurement &amp; Suppliers', 'Suppliers · Stock Purchases · Approve Stock · Supplier Advances', 'Director, CFO, HOD, Operations'],
    ['Poultry Farm', 'Farm Hub · Flock Batches · Daily Pen Logs · Egg Collections · Feed &amp; Vet Store · Health &amp; Biosecurity · Farm Gate Sales · Farm Expenses · Daily Report', 'Director, CFO, Farm Manager'],
    ['Milling &amp; Warehouse', 'Products &amp; Pricing · Daily Cleaning · Approve Cleaning · Grade Transfers · Stock Counts · Stock Reconciliation · Opening Stock · Cost Calculator', 'Director, CFO, HOD, Operations'],
    ['Sales &amp; Export', 'Customers · Purchase Orders · Approve PO · Customer Payments · Dispatches · Export Ledger · Waste Sales', 'Director, CFO, HOD, Operations'],
    ['Treasury &amp; Capital', 'Bank Accounts · FX Rates · Bank Instructions · Imprest / Petty Cash · Investments · Fixed Assets', 'Director, CFO, Accountant (Investments: Director, CFO)'],
    ['Accounting &amp; GL', 'Books Health · Chart of Accounts · Journals · Bank Feeds · Reconciliation · Payables &amp; Bills · Receivables &amp; Invoices · VAT &amp; WHT · Budgets · Financial Statements · Period Close', 'Director, CFO, Accountant'],
    ['HR &amp; Payroll', 'HR Dashboard · Recruitment · Employees · Attendance · Piece-Rate Sheets · Leave &amp; Relief (HOD sees “Leave Approvals”) · Loans &amp; Advances · Payroll · Performance · Employee Relations · Offboarding · My HR Record', 'Director, CFO, HR Manager (Leave: HOD)'],
    ['Documents', 'Shareable Documents · Invoices &amp; Terms · Waybills &amp; Permits · Production Logs · Ledgers &amp; Reports', 'Any role holding the underlying permission'],
    ['Finance &amp; Governance', 'Farm House Finance · Fiscal Periods · Expenses · Payables &amp; Sukuk · Approval Tickets · Users &amp; Audit · Database &amp; Exports', 'Director, CFO (Users &amp; Audit: Director, CFO; Database &amp; Exports: Director)'],
  ],
)}

${callout('note', `<span class="callout-title">Why the rail differs per role</span>
<p>If a colleague describes a menu item you cannot see, it is almost certainly a permission or role gate, not a missing feature. Chapter 2 carries the full access matrix; if you believe you should hold a permission you do not, that is a change to request from the Director, not something to work around.</p>`)}

## 1.5 The command palette and keyboard

Pressing [[⌘K]] (macOS) or [[Ctrl K]] opens the command palette from anywhere inside the shell. It searches the navigation by label and routes only to pages the signed-in role can open. It is the fastest way to move between, say, *Bank Feeds* and *Journals* during a reconciliation without hunting through the rail.

## 1.6 Reading the numbers on any screen

Three conventions govern every monetary and quantity figure in the system, and they are enforced by [[src/lib/money.ts]], not by the screens:

${table(
  ['Kind', 'Precision', 'Example'],
  [
    ['Money (NGN, USD)', '2 decimal places', '[[₦1,544,644.92]]'],
    ['Exchange rates', '4 decimal places', '[[1,387.0000]]'],
    ['Kilograms', '3 decimal places', '[[1,250.000 kg]]'],
  ],
)}

Rates are read as decimals and money is rounded only at the point of presentation; the engines carry full decimal precision until a figure is displayed or journalised. That discipline is why a mass balance that ties on screen ties to the kobo in the ledger.

${callout('tip', `<span class="callout-title">The EV identity is not an opinion</span>
<p>The headline figure on the CFO Control Center — the asset-backed enterprise value — is defined as total assets minus total liabilities, and the bridge control line must tie to the kobo. If it ever showed a variance, that would be a defect to report, not a rounding difference to accept. Chapter 4 and Chapter 11 both spell this out.</p>`)}

## 1.7 The devices this manual covers

The ERP is responsive. The same screens are used on a desktop in the Lagos office, on a tablet in the mill, and on a phone at the farm gate. Below are the three role workspaces as they render on a 390-pixel phone:

${fig('mobile-ops-home', 'Operations staff on a phone — the Stock &amp; Milling dashboard collapses to a single column, with the summary cards stacked and the tables scrollable.', { num: '1.5', small: true })}

${fig('mobile-farm-home', 'The Farm Manager&rsquo;s phone view of the Farm Hub. This is the screen a farm manager opens at 6 a.m. to log the first pen round.', { num: '1.6', small: true })}

${fig('mobile-hr-home', 'The HR Manager&rsquo;s phone view of the HR Dashboard.', { num: '1.7', small: true })}

${fig('mobile-dock', 'The five-slot mobile bottom dock, which gives phone users one-tap access to the most-used destinations for their role.', { num: '1.8', small: true })}
`;
}
