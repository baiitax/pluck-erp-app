import { callout, fig, formula, table } from '../md';

export default function ch03(): string {
  return `
# <span class="chnum">Chapter 3</span>Authentication, Governance & The Lock System

<p class="lede">The ERP holds the company&rsquo;s prices, payroll and treasury. This chapter covers how a session is created and defended, how passwords are stored and rotated, how an account is locked out of its own privileges until it resets, and how the approval-ticket system lets one person hand an exceptional decision to another with a written record.</p>

## 3.1 The sign-in screen

There is exactly one unauthenticated route: [[/login]]. Every other path in the application, including the home page, runs through the proxy first.

${fig('login', 'The sign-in screen. The left panel states the house rules — mass balance, IAS 2 costing, asset-backed enterprise value — and carries the security notice; the right panel is the email / password form.', { num: '3.1' })}

## 3.2 How a password is stored

Passwords are never stored in plaintext and are never reversible. The application uses Node&rsquo;s built-in [[scrypt]] with a per-password 16-byte salt:

${formula('Password storage — src/lib/password.ts', `
Hash format    scrypt$N$r$p$salt_b64$hash_b64
  N  = 32768   (cost, 1 << 15)
  r  = 8
  p  = 1
  keylen = 64   salt = 16 random bytes per password

verifyPassword(): timingSafeEqual(derived, stored)   // constant-time compare
malformed input  → returns false, never throws       // no login oracle
`)} 

Accounts that arrived from the legacy PHP system may still carry a [[$2b$12$]] **bcrypt** hash; the verifier detects the [[$2b$]]/[[$2a$]]/[[$2y$]] prefix and routes those rows through [[bcryptjs]] instead, so old accounts keep working without a forced migration. Every new or reset password is written in the native scrypt format.

<div class="callout callout-note">
<span class="callout-title">Passwords never leave the server</span>
<p>No screen in the system — not the user list, not the audit log — ever displays a stored hash. When this manual was verified, each credential was checked by running the application&rsquo;s own <code>verifyPassword</code> against the stored hash, not by reading a plaintext value out of the database.</p>
</div>

## 3.3 The session

A successful sign-in writes a signed, HTTP-only session cookie named [[pluck_session]]. That cookie is the only thing the proxy trusts. Its payload carries the identity, the role and — importantly — a [[sessionVersion]] integer and the [[mustChangePassword]] flag. Two security properties follow from that:

${table(
  ['Mechanism', 'How it works', 'What it defends against'],
  [
    ['HTTP-only, signed cookie', 'The token is signed with [[AUTH_SECRET]]; the client cannot read or forge it', 'Session tampering, XSS cookie theft'],
    ['[[sessionVersion]]', 'Bumped on every password change; a stale cookie whose version no longer matches is rejected', 'A stolen cookie surviving a password reset'],
    ['[[mustChangePassword]] in session', 'Carried in the cookie so the proxy can enforce the reset without a database read on every request', 'An account reaching live data before its first password is set'],
    ['Role re-read from DB', 'The role is resolved from the [[users]] row, not trusted from the request', 'Privilege escalation via a stale claim'],
  ],
)}

## 3.4 The lock: forced password rotation

When an account is flagged [[mustChangePassword]] — which is the state of every newly created user and every account whose password was set administratively — the proxy will not let that session touch anything except [[/profile]]. The decision order in [[src/lib/route-access.ts]] is deliberate:

${formula('Route decision order — src/lib/route-access.ts', `
decideAuthenticatedRoute(session, pathname):

  1. if isAlwaysAllowedPath(pathname)          → ALLOW   // /login, /forgot, /reset …
  2. if session.mustChangePassword             → REDIRECT /profile?forcePasswordReset=1
  3. if !canRoleAccessPath(session.role, path) → REDIRECT ROLE_LANDING[session.role]
  4. otherwise                                 → ALLOW
`)} 

The consequence is a hard lock in the safe direction: a flagged account **cannot reach a single business screen** until it has chosen a new password. It cannot be sidestepped by typing a URL, because the check runs before any page renders.

${callout('warn', `<span class="callout-title">If you see the forced-reset screen</span>
<p>That is the lock doing its job, not an error. You must set a new password that meets the policy before the system will route you anywhere else: <strong>at least 8 characters, at most 128, with an uppercase letter, a lowercase letter, and at least one digit or symbol</strong>. The message shown when a password fails this test is <em>“Password must be 8–128 characters, with upper, lower and a digit or symbol.”</em></p>`)}

After a successful reset the [[sessionVersion]] is incremented, the flag is cleared, and the proxy re-evaluates the route — the next navigation lands on the role&rsquo;s normal home.

## 3.5 Sign-in failures and lock behaviour

A failed sign-in never reveals whether the email exists — the same generic message is returned for an unknown email and a wrong password, so the login form cannot be used to enumerate accounts. Every sign-in attempt, successful or not, is written to [[audit_logs]]. Every successful sign-in writes a [[USER_LOGIN]] row, and every logout writes a [[USER_LOGOUT]] row, both in the same transaction as the state change so the record cannot be lost if the request fails afterwards.

${table(
  ['Event', 'Audit action written', 'Actor recorded'],
  [
    ['Successful sign-in', '[[USER_LOGIN]]', 'The signing-in user'],
    ['Sign-out', '[[USER_LOGOUT]]', 'The signing-out user'],
    ['Password change / reset', 'Password-rotation audit row with [[forcedRotation]] before/after', 'The user'],
    ['User created', 'User-creation row with role and staff code', 'The creating Director/CFO'],
    ['User deactivated', 'Deactivation row with the prior active state', 'The acting Director/CFO'],
  ],
)}

## 3.6 Governance: the approval-ticket system

Not every decision fits a fixed maker–checker pair. Sometimes a person needs a second signature on something that is not a standard document — an exceptional write-off, an out-of-policy payment, a one-off release. That is what **Approval Tickets** at [[/governance/tickets]] are for: a written request, routed to a named approver, with a permanent record of who asked, who decided, and why.

Any role holding [[tickets.create]] (which is every operational role) can raise a ticket. Only a role holding [[tickets.approve]] (HOD, CFO, Director) can decide it.

${fig('tickets', 'The approval-ticket register at [[/governance/tickets]]. Each ticket names the requester, the approver, the subject and the decision state.', { num: '3.2' })}

${table(
  ['Ticket field', 'Meaning', 'Why it matters'],
  [
    ['Reference ([[TKT-…]])', 'Allocated by [[allocateRef(tx, { prefix: \'TKT\', table: \'approval_tickets\', column: \'ticket_ref\' })]] inside the transaction', 'Two tickets raised at once can never share a number'],
    ['Type', 'One of [[ADVANCE_REQUEST]], [[PAYMENT_REQUEST]], [[EXPENSE_REQUEST]], [[BANK_INSTRUCTION]], [[OTHER]]', 'Tells the approver what kind of decision is being asked for'],
    ['Title', 'Short subject, 3–200 characters', 'What appears in the register'],
    ['Description', 'Free text up to 2,000 characters', 'The written justification the audit trail relies on'],
    ['Amount', 'Optional Naira and/or USD amount', 'Quantifies the request when there is a sum involved'],
    ['Requester', 'The signed-in user; recorded as [[requestedById]]', 'A ticket is never anonymous'],
    ['Status', '[[PENDING]] on creation; then [[APPROVED]], [[REJECTED]] or [[CANCELLED]]', 'The only terminal outcomes — there is no silent close'],
    ['Decision', '[[decidedById]], [[decidedAt]] and a [[decisionNote]]', 'Records who decided, when, and why'],
  ],
)}

${callout('tip', `<span class="callout-title">When to raise a ticket instead of a document</span>
<p>Use the normal document flow — stock purchase, cleaning run, PO, expense — whenever the action has a home in the system. Use an approval ticket when the decision is <em>exceptional</em> and needs a second signature that the standard maker–checker pair cannot express. The ticket becomes the audit evidence for why the exception was allowed.</p>`)}

## 3.7 Audit: the permanent record

Every state-changing action in the system writes an [[audit_logs]] row through [[recordAuditLog(tx, …)]], in the same database transaction as the change itself. That design means there is no such thing as a change without a record: if the business write commits, the audit row commits with it; if it rolls back, so does the audit row.

${formula('Audit record shape — src/services/audit-service.ts', `
recordAuditLog(tx, {
  actorId, actorRole,
  entityType, entityId,
  action,
  before,     // JSON snapshot of the prior state (nullable)
  after,      // JSON snapshot of the new state (nullable)
})
`)} 

The audit log is read at [[/settings/users]], where the Director or CFO can filter to a single account and see its full history — sign-ins, role changes, creations and deactivations. Directories that hold [[reports.audit_view]] (Director, CFO, Accountant) or [[reports.export_audit]] (Director, CFO) can also pull the audit export.

${fig('users', 'The Users &amp; Audit surface, where the audit log is inspected per account.', { num: '3.3' })}

## 3.8 The fiscal-period lock — a second kind of lock

Beyond the session lock, the books themselves are locked per period. An open fiscal period accepts postings; a closed period refuses them, enforced in the database by a trigger that raises [[enforce_open_fiscal_period]] for any journal entry dated into a closed period. This is the lock that stops a late adjustment from silently rewriting a month that has already been reported.

${table(
  ['Lock', 'Layer', 'Refuses with'],
  [
    ['Session forced-reset', 'Proxy (before every page)', 'Redirect to [[/profile?forcePasswordReset=1]]'],
    ['Role / permission', 'Proxy + page guard + action', 'Redirect to the role landing page, or a 403 from the action'],
    ['Closed fiscal period', 'Database trigger', 'PostgreSQL exception [[enforce_open_fiscal_period]]'],
    ['Maker = checker', 'Action / service', 'Refusal when the approver is the capturer'],
    ['Last active Director', 'Action', 'Refusal to deactivate the final active Director'],
  ],
)}

${callout('danger', `<span class="callout-title">Do not work around a lock</span>
<p>Every lock in this chapter exists because something went wrong without it. If the system refuses an action — a closed period, a role gate, a maker–checker rule — the correct response is to open the period properly (Fiscal Periods, Chapter 7), request the right permission (Chapter 2), or raise an approval ticket (above). There is no supported way to post into a closed period or to approve your own document, and no report in the system will treat such a posting as valid.</p>`)}
`;
}
