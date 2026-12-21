import { callout, fig, table } from '../md';

export default function ch02(): string {
  return `
# <span class="chnum">Chapter 2</span>Roles, Access Matrix & Credentials Directory

<p class="lede">Seven roles, sixty-five permissions, and three enforcement layers that must all agree before a screen opens. This chapter is the authoritative reference for who can do what — and it closes with the verified credentials directory: one pre-provisioned account per role, each checked against the live authentication path.</p>

## 2.1 The seven roles

Every human who signs in has exactly one role, stored on their [[users]] row and carried inside the session cookie. What the role can do is derived from a static matrix in [[src/lib/rbac.ts]], never from a per-user switch.

${table(
  ['Role', 'Label in the UI', 'Who it is', 'Its workspace'],
  [
    ['[[DIRECTOR]]', 'Director', 'The owner-principal. Signs the exceptional, holds every permission.', 'The whole system, including *Database &amp; Exports*'],
    ['[[CFO]]', 'Chief Financial Officer', 'The controller. Reconciles the books, owns treasury and payroll release.', 'Everything except user management'],
    ['[[ACCOUNTANT]]', 'Accountant', 'The bookkeeper. Lives in the general ledger and its sub-ledgers.', '**Accounting &amp; GL only**'],
    ['[[HOD]]', 'Head of Department', 'The receiving and approving desk for stock, cleaning, POs and advances.', 'Procurement, Milling, Sales, plus the HR leave queue'],
    ['[[OPERATIONS_STAFF]]', 'Operations Staff', 'Weighbridge, cleaning runs, transfers, dispatches, petty cash capture.', 'Provides the data; cannot approve it'],
    ['[[FARM_MANAGER]]', 'Farm Manager', 'Runs the poultry site — flocks, pen logs, eggs, store, health, gate sales.', '**Poultry Farm only**'],
    ['[[HR_MANAGER]]', 'HR Manager', 'The people desk — recruitment, employees, attendance, payroll preparation.', '**HR &amp; Payroll only**, plus [[/my-hr]]'],
  ],
)}

## 2.2 How access is enforced — three layers that must agree

A permission is only real if it is checked on the server. The system does not trust the sidebar, the button, or the URL. Each of the following is checked independently, and a request must pass all of them:

${table(
  ['Layer', 'Where it lives', 'What it stops'],
  [
    ['Route gate (proxy)', '[[src/proxy.ts]] + [[src/lib/route-access.ts]]', 'An unauthenticated or out-of-role URL navigation — redirects before the page renders'],
    ['Page / action guard', '[[requirePermission(...)]], [[requireXxxOrRedirect(...)]] in every [[page.tsx]] and Server Action', 'A hand-crafted POST or direct GET that bypasses the UI'],
    ['UI predicate', '[[can(role, permission)]] in the sidebar and disabled CTAs', 'Showing an action that would be refused — hygiene, not security'],
  ],
)}

<div class="callout callout-warn">
<span class="callout-title">The URL is not a permission</span>
<p>Typing [[/hr/payroll]] into the address bar as an HOD does not open payroll. The proxy resolves the role, consults the route policy, and redirects to the role&rsquo;s own landing page. If a link to a page you cannot open exists anywhere, following it will simply bounce you home.</p>
</div>

### Where each role lands after sign-in

${table(
  ['Role', 'Landing route', 'First screen'],
  [
    ['[[DIRECTOR]]', '[[/]]', 'CFO Financial Control Center'],
    ['[[CFO]]', '[[/]]', 'CFO Financial Control Center'],
    ['[[ACCOUNTANT]]', '[[/accounting]]', 'Books Health'],
    ['[[HOD]]', '[[/dashboard/stock]]', 'Stock &amp; Milling'],
    ['[[OPERATIONS_STAFF]]', '[[/dashboard/stock]]', 'Stock &amp; Milling'],
    ['[[FARM_MANAGER]]', '[[/farm]]', 'Farm Hub'],
    ['[[HR_MANAGER]]', '[[/hr]]', 'HR Dashboard'],
  ],
)}

## 2.3 The permission matrix

There are 65 unique permissions, grouped by domain. Rather than print a 7 × 65 grid, the table below gives each role&rsquo;s full permission **count** and what it covers; the domain reference follows.

${table(
  ['Role', 'Held', 'What it covers'],
  [
    ['[[DIRECTOR]]', '<b>65 / 65</b>', 'Every permission in the matrix. The only role that holds [[users.manage]].'],
    ['[[CFO]]', '<b>64 / 65</b>', 'Everything except [[users.manage]] — the CFO cannot create or administer user accounts.'],
    ['[[HOD]]', '<b>35 / 65</b>', 'Procurement &amp; stock (read / capture / approve), cleaning (read / capture / approve), transfers (read / capture), reconciliation (**read only**), sales PO (read / capture), payments (read), dispatches (read / capture), waste (read / capture), treasury (read only — banks, fx, instructions, imprest, payables, investments, assets), expenses (read / capture / approve), reports (view), tickets (create / approve), customers &amp; suppliers (write)'],
    ['[[OPERATIONS_STAFF]]', '<b>19 / 65</b>', 'The capture desk, with **no approve anywhere**: master (read), stock (read / capture), advances (read), cleaning (read / capture), transfers (read / capture), reconciliation (read), dispatches (read / capture), waste (read / capture), imprest (read / capture), expenses (read / capture), reports (view), tickets (create)'],
    ['[[ACCOUNTANT]]', '<b>7 / 65</b>', '[[accounting.read]], [[accounting.capture]], [[master.read]], [[suppliers.write]], [[customers.write]], [[reports.view]], [[reports.audit_view]] — the general ledger, its reports and its sub-ledgers. No capture on stock, sales, treasury or expenses.'],
    ['[[HR_MANAGER]]', '<b>7 / 65</b>', '[[hr.read]], [[hr.capture]], [[hr.approve]], [[payroll.prepare]], [[master.read]], [[reports.view]], [[tickets.create]] — the people desk end-to-end, but **no [[payroll.approve]]** and no accounting permission.'],
    ['[[FARM_MANAGER]]', '<b>6 / 65</b>', '[[farm.read]], [[farm.capture]], [[expenses.read]], [[expenses.capture]], [[reports.view]], [[tickets.create]] — inside [[/farm/*]] only; **no [[farm.approve]]** and no export permission of any kind.'],
  ],
)}

<div class="callout callout-note">
<span class="callout-title">The two absences that matter most</span>
<p><strong>The HR Manager cannot approve payroll.</strong> It holds [[payroll.prepare]] but not [[payroll.approve]]; every money-release signature — payroll, piece-rate payout, loan disbursement, terminal settlement — remains with the CFO or Director. <strong>The Farm Manager cannot approve its own write-offs.</strong> It holds no [[farm.approve]], so mortality write-offs and DOC costing always pass to a second pair of eyes. Note also that [[hr.leave.review]] sits with the Director, CFO and HOD: the HR Manager runs the entire HR lifecycle without it, because its own [[hr.approve]] already carries the leave decision.</p>
</div>

### Permission domains

${table(
  ['Domain', 'Permissions'],
  [
    ['master', '[[master.read]], [[master.write]]'],
    ['stock', '[[stock.read]], [[stock.capture]], [[stock.approve]]'],
    ['advances', '[[advances.read]], [[advances.capture]], [[advances.approve]]'],
    ['cleaning', '[[cleaning.read]], [[cleaning.capture]], [[cleaning.approve]]'],
    ['transfers', '[[transfers.read]], [[transfers.capture]]'],
    ['reconciliation', '[[reconciliation.read]], [[reconciliation.capture]], [[reconciliation.approve]]'],
    ['po', '[[po.read]], [[po.capture]], [[po.approve]]'],
    ['payments', '[[payments.read]], [[payments.capture]]'],
    ['dispatches', '[[dispatches.read]], [[dispatches.capture]]'],
    ['waste', '[[waste.read]], [[waste.capture]]'],
    ['banks', '[[banks.read]], [[banks.write]]'],
    ['fx', '[[fx.read]], [[fx.write]], [[fx.approve]]'],
    ['instructions', '[[instructions.read]], [[instructions.create]], [[instructions.approve]]'],
    ['imprest', '[[imprest.read]], [[imprest.capture]]'],
    ['payables', '[[payables.read]], [[payables.write]]'],
    ['settlements', '[[settlements.capture]]'],
    ['investments', '[[investments.read]], [[investments.write]]'],
    ['assets', '[[assets.read]], [[assets.write]]'],
    ['expenses', '[[expenses.read]], [[expenses.capture]], [[expenses.approve]]'],
    ['reports', '[[reports.view]], [[reports.export_audit]], [[reports.audit_view]]'],
    ['tickets', '[[tickets.create]], [[tickets.approve]]'],
    ['customers / suppliers', '[[customers.write]], [[suppliers.write]]'],
    ['users', '[[users.manage]]'],
    ['farm', '[[farm.read]], [[farm.capture]], [[farm.approve]], [[farm.manage]]'],
    ['accounting', '[[accounting.read]], [[accounting.capture]], [[accounting.approve]]'],
    ['hr', '[[hr.read]], [[hr.capture]], [[hr.approve]]'],
    ['payroll', '[[payroll.prepare]], [[payroll.approve]]'],
  ],
)}

### The maker–checker split, at a glance

The matrix is deliberately built so that the person who **captures** a document is almost never the person who **approves** it. The pattern repeats in every domain:

${table(
  ['Document', 'Maker (captures)', 'Checker (approves)'],
  [
    ['Stock purchase', 'Operations Staff ([[stock.capture]])', 'HOD ([[stock.approve]]) or Director/CFO'],
    ['Daily cleaning run', 'Operations Staff ([[cleaning.capture]])', 'HOD ([[cleaning.approve]])'],
    ['Stock count variance', 'Operations Staff ([[reconciliation.capture]])', 'HOD/CFO ([[reconciliation.approve]])'],
    ['Sales purchase order', 'HOD ([[po.capture]])', 'Director/CFO ([[po.approve]])'],
    ['Supplier advance', 'Operations ([[advances.capture]])', 'HOD/CFO ([[advances.approve]])'],
    ['Expense', 'Operations / Farm / HR ([[expenses.capture]])', 'CFO/Director ([[expenses.approve]])'],
    ['Bank instruction', 'CFO ([[instructions.create]])', 'Director ([[instructions.approve]])'],
    ['FX rate', 'CFO ([[fx.write]])', 'Director ([[fx.approve]])'],
    ['Payroll run', 'HR Manager ([[payroll.prepare]])', 'CFO/Director ([[payroll.approve]])'],
  ],
)}

## 2.4 The HR leave exception

The [[/hr]] tree is closed to every role except Director, CFO and HR Manager, with **one** exception: the HOD. The HOD holds [[hr.leave.review]] and may open exactly one HR page — [[/hr/leave]], shown in its sidebar as *Leave Approvals* rather than *Leave &amp; Relief*. That page is salary-free by construction: it carries the leave request and its dates, never a payslip or a pay figure. Every other [[/hr]] route is shut to the HOD at the proxy, the page guard and the action.

${fig('hr-leave-hod', 'The HOD&rsquo;s leave approval queue at [[/hr/leave]]. This is the only HR page the HOD may open, and it deliberately shows no salary data — a first-line review of dates and relief cover, not of pay.', { num: '2.1' })}

## 2.5 Users, roles and audit

User administration is a Director/CFO surface at [[/settings/users]]. The page shows every account with its role, staff code, active state and last session, and it links straight into the audit log for any user.

${fig('users', 'Users, roles and audit inspection at [[/settings/users]]. Each account carries its role, staff code and active flag; the two Director accounts and the deactivated review accounts are visible here.', { num: '2.2' })}

Account creation and deactivation follow hard rules enforced in [[src/actions/admin.ts]]:

${table(
  ['Rule', 'Behaviour'],
  [
    ['Create user', '[[createUserAction]] — Director or CFO only. Validates [[userSchema]]: unique email and unique staff code, role from the seven-role enum, password meeting [[strongPasswordSchema]]'],
    ['Farm Manager auto-provision', 'When the role is [[FARM_MANAGER]], the action also creates a [[farm_managers]] row via [[allocateRef]] with prefix [[FM]], and attaches the primary farm site'],
    ['First sign-in', 'New accounts are created with [[mustChangePassword: true]]; the first login is forced to [[/profile?forcePasswordReset=1]]'],
    ['Deactivate', '[[toggleUserActiveAction]] — refuses to deactivate yourself; refuses to deactivate the **last active Director**; locks the target row [[FOR UPDATE]]'],
    ['Audit', 'Every create, deactivate and role change writes an [[audit_logs]] row naming the actor, the entity and the before/after value'],
  ],
)}

## 2.6 The verified credentials directory

The accounts below were **provisioned for this manual** so that training, audit and acceptance testing can be run without touching live business data. Each was created as an idempotent upsert (re-running the provisioning script updates the same rows rather than duplicating them), each is a real, active account that authenticates through the live login path, and each password was verified against the stored hash using the application&rsquo;s own [[verifyPassword]] (scrypt) routine.

${table(
  ['Role', 'Email', 'Staff code', 'Password', 'Verified', 'Lands on'],
  [
    ['[[DIRECTOR]]', '[[director.manual@pluckagro.com]]', '[[PLK-MAN-0001]]', '<span class="pwd">Set via MANUAL_PASSWORD</span>', '<span class="okflag">✓ login</span>', '[[/]]'],
    ['[[CFO]]', '[[cfo.manual@pluckagro.com]]', '[[PLK-MAN-0002]]', '<span class="pwd">Set via MANUAL_PASSWORD</span>', '<span class="okflag">✓ login</span>', '[[/]]'],
    ['[[ACCOUNTANT]]', '[[accountant.manual@pluckagro.com]]', '[[PLK-MAN-0003]]', '<span class="pwd">Set via MANUAL_PASSWORD</span>', '<span class="okflag">✓ login</span>', '[[/accounting]]'],
    ['[[HR_MANAGER]]', '[[hr.manual@pluckagro.com]]', '[[PLK-MAN-0005]]', '<span class="pwd">Set via MANUAL_PASSWORD</span>', '<span class="okflag">✓ login</span>', '[[/hr]]'],
    ['[[FARM_MANAGER]]', '[[farm.abuja.manual@pluckagro.com]]', '[[PLK-MAN-0006]]', '<span class="pwd">Set via MANUAL_PASSWORD</span>', '<span class="okflag">✓ login</span>', '[[/farm]]'],
    ['[[HOD]]', '[[hod.manual@pluckagro.com]]', '[[PLK-MAN-0007]]', '<span class="pwd">Set via MANUAL_PASSWORD</span>', '<span class="okflag">✓ login</span>', '[[/dashboard/stock]]'],
    ['[[OPERATIONS_STAFF]]', '[[ops.manual@pluckagro.com]]', '[[PLK-MAN-0008]]', '<span class="pwd">Set via MANUAL_PASSWORD</span>', '<span class="okflag">✓ login</span>', '[[/dashboard/stock]]'],
  ],
)}

<div class="callout callout-danger">
<span class="callout-title">Training credentials — rotate before use</span>
<p>All seven accounts share the password <code>MANUAL_PASSWORD</code> and all have <code>mustChangePassword</code> set to <code>false</code> so that a reviewer can step straight into each role. That is appropriate for a controlled training or audit session and <strong>nowhere else</strong>. Before these accounts are used outside such a session, each password must be rotated to a unique secret via <code>/profile</code>, and any account not currently needed should be deactivated at <code>/settings/users</code>. The provisioning script is idempotent: re-running it resets the same seven rows and never duplicates or deletes business data.</p>
</div>

### The Farm Manager account in detail

The Farm Manager credentials carry extra structure, because a Farm Manager is always attached to a specific site. The account [[farm.abuja.manual@pluckagro.com]] is scoped to **[[FRM-ABUJA-01]] — Abuja Integrated Farm**, with [[canViewAllSites: false]], an approval limit of ₦250,000 and a mortality tolerance of 0.50%. That site scoping is what makes the farm workspace safe to hand to a site operator: the manager sees its own site&rsquo;s flocks and eggs, not the group&rsquo;s.

${table(
  ['Farm Manager field', 'Value on the manual account'],
  [
    ['Farm Manager code', '[[FM-2026-00x]] (allocated via [[allocateRef]] prefix [[FM]])'],
    ['Primary farm site', '[[FRM-ABUJA-01]] — Abuja Integrated Farm'],
    ['View all sites', '[[false]] — this account sees only its own site'],
    ['Approval limit', '₦250,000 per document'],
    ['Mortality tolerance', '0.50% of opening live birds per day'],
  ],
)}

## 2.7 What to do when access is wrong

${table(
  ['Symptom', 'Likely cause', 'Fix'],
  [
    ['A menu item another role sees is missing for you', 'Your role lacks the permission, or the item names a role list that excludes you', 'Confirm the intended scope with the Director; access changes are not self-service'],
    ['You are bounced to your landing page when opening a link', 'The route policy does not permit your role at that path', 'Nothing is broken — ask the sender for the document through a route you can open'],
    ['You are forced to change your password on first login', '[[mustChangePassword]] is [[true]] on your account', 'Complete the reset at [[/profile]]; you will then land normally'],
    ['You cannot approve a document you captured', 'Maker–checker: the approver must be a different role', 'Route it to the HOD, CFO or Director as the matrix above requires'],
    ['A colleague&rsquo;s account was deactivated by mistake', 'Someone used [[toggleUserActiveAction]]', 'Only a Director or CFO can reactivate it; the audit log records who deactivated it'],
  ],
)}
`;
}
