import type { Metadata } from 'next';
import Link from 'next/link';
import { BsExclamationTriangle, BsPersonBadge, BsShieldLock } from 'react-icons/bs';

import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import FormShell from '@/components/forms/FormShell';
import { Field, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { updateProfileAction, changePasswordAction } from '@/actions/auth-actions';
import { requireProfileSessionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { ROLE_LABEL } from '@/lib/rbac';
import { ROLE_LANDING } from '@/lib/route-access';

export const metadata: Metadata = { title: 'My Profile' };

/**
 * Profile — identity card, forced password-reset alert (`?forcePasswordReset=1`
 * from the route guard when `must_change_password` is set), contact update,
 * password rotation and the last 20 audit events recorded by this user.
 */
export default async function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ forcePasswordReset?: string }>;
}) {
  const session = await requireProfileSessionOrRedirect();
  const sp = await searchParams;
  const forced = sp.forcePasswordReset === '1';

  const res = await runQuery(
    () =>
      db.user.findUnique({
        where: { id: session.userId },
        select: {
          staffCode: true,
          fullName: true,
          email: true,
          phone: true,
          role: true,
          mustChangePassword: true,
          createdAt: true,
        },
      }),
    'Profile',
  );

  const logsRes = await runQuery(
    () =>
      db.auditLog.findMany({
        where: { actorId: session.userId },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { id: true, action: true, entityType: true, entityId: true, createdAt: true, ipAddress: true },
      }),
    'ProfileAuditLogs',
  );

  const showForcedAlert = forced || (res.ok && res.data ? res.data.mustChangePassword : false);
  // Role landing — where to go once the password is rotated. A forced-reset
  // account has an empty sidebar, so without this link the page is a dead end.
  const landingHref = ROLE_LANDING[session.role];

  return (
    <div className="space-y-5">
      <header className="report-header mb-2">
        <div className="report-company">
          <div className="report-logo-placeholder">PA</div>
          <div>
            <p className="report-company-name">Pluck Agro Allied Limited</p>
            <p className="report-doc-title">User Profile — {session.fullName}</p>
          </div>
        </div>
      </header>

      <div className="min-w-0">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-muted">Account</p>
        <h2 className="text-2xl font-bold tracking-tight text-cfo-ink">My Profile</h2>
        <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-cfo-muted">
          Your identity, contact details, password and the audit trail of your last 20 actions in the workspace.
        </p>
      </div>

      {showForcedAlert && (
        <div
          role="alert"
          className="cfo-card flex items-start gap-2.5 border-cfo-orange/40 bg-cfo-orange-soft px-4 py-3 text-[12px] leading-relaxed text-cfo-orange print-avoid-break"
        >
          <BsExclamationTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
          <div>
            <p className="font-bold">Password change required before continuing.</p>
            <p className="mt-0.5 font-medium">
              Your account was migrated from the legacy system and is still using a temporary credential. Set a new
              password below (minimum 8 characters with upper case, lower case and a number or symbol), then return
              to the workspace.
            </p>
            <p className="mt-1.5 font-medium">
              The navigation stays empty until this is done — every other page bounces you straight back here. Once
              your new password is saved,{' '}
              <Link href={landingHref} className="font-bold underline decoration-cfo-orange/50 underline-offset-2 hover:decoration-cfo-orange">
                continue to your workspace
              </Link>
              .
            </p>
          </div>
        </div>
      )}

      {!res.ok || !res.data ? (
        <FinancialFailSafe source="Your profile record" detail={res.ok ? 'User record not found.' : res.error} onRetryHref="/profile" />
      ) : (
        <>
          {/* ---------------- Identity card ---------------- */}
          <section className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <span
                  className="grid h-14 w-14 place-items-center rounded-2xl text-[18px] font-bold text-white"
                  style={{ background: 'linear-gradient(135deg, #1d3218, #314a27)' }}
                  aria-hidden
                >
                  {initials(res.data.fullName)}
                </span>
                <div>
                  <p className="text-[17px] font-bold tracking-tight text-cfo-ink">{res.data.fullName}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-cfo-muted">
                    <BsPersonBadge size={12} aria-hidden />
                    <b className="font-semibold text-cfo-ink">{ROLE_LABEL[res.data.role]}</b>
                    <span aria-hidden>·</span>
                    <span className="font-mono font-semibold">{res.data.staffCode}</span>
                  </p>
                  <p className="mt-0.5 text-[11.5px] text-cfo-muted">{res.data.email}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`cfo-pill ${
                    res.data.mustChangePassword ? 'cfo-pill-orange' : 'cfo-pill-green'
                  }`}
                >
                  <BsShieldLock size={11} className="mr-1" aria-hidden />
                  {res.data.mustChangePassword ? 'Temporary password — rotation required' : 'Password policy satisfied'}
                </span>
              </div>
            </div>

            <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-3 border-t border-cfo-line pt-4 text-[12px] sm:grid-cols-4">
              <div>
                <dt className="cfo-kpi-label">Staff code</dt>
                <dd className="mt-1 font-mono font-bold text-cfo-ink">{res.data.staffCode}</dd>
              </div>
              <div>
                <dt className="cfo-kpi-label">Role</dt>
                <dd className="mt-1 font-bold text-cfo-ink">{ROLE_LABEL[res.data.role]}</dd>
              </div>
              <div>
                <dt className="cfo-kpi-label">Account created</dt>
                <dd className="mt-1 tabular font-semibold text-cfo-ink">{day(res.data.createdAt)}</dd>
              </div>
              <div>
                <dt className="cfo-kpi-label">Phone on file</dt>
                <dd className="mt-1 tabular font-semibold text-cfo-ink">{res.data.phone ?? '—'}</dd>
              </div>
            </dl>
          </section>

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            {/* ---------------- Contact details ---------------- */}
            <section className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
              <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Contact Details</h3>
              <p className="mt-0.5 text-[11px] text-cfo-muted">
                Your name, email and role are managed by an administrator. You may keep your phone number current
                here.
              </p>
              <FormShell action={updateProfileAction} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Full name">
                  <TextInput value={res.data.fullName} readOnly disabled />
                </Field>
                <Field label="Email">
                  <TextInput value={res.data.email} readOnly disabled />
                </Field>
                <Field label="Phone" hint="Shown on internal documents where your name appears.">
                  <TextInput name="phone" defaultValue={res.data.phone ?? ''} placeholder="+234 …" autoComplete="tel" />
                </Field>
                <div className="flex items-end">
                  <SubmitButton>Save Phone</SubmitButton>
                </div>
              </FormShell>
            </section>

            {/* ---------------- Password rotation ---------------- */}
            <section className="cfo-card cfo-card-pad border-cfo-navy/20 print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
              <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Change Password</h3>
              <p className="mt-0.5 text-[11px] text-cfo-muted">
                Minimum 8 characters with at least one upper-case letter, one lower-case letter and one number or
                symbol. Changing your password also clears the temporary-credential flag.
              </p>
              <FormShell action={changePasswordAction} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label="Current password">
                  <TextInput name="currentPassword" type="password" autoComplete="current-password" required />
                </Field>
                <Field label="New password">
                  <TextInput name="newPassword" type="password" minLength={8} autoComplete="new-password" required />
                </Field>
                <Field label="Confirm new password">
                  <TextInput name="confirmPassword" type="password" minLength={8} autoComplete="new-password" required />
                </Field>
                <div className="flex items-end sm:col-span-3">
                  <SubmitButton variant={res.data.mustChangePassword ? 'danger' : 'primary'}>
                    {res.data.mustChangePassword ? 'Set New Password' : 'Update Password'}
                  </SubmitButton>
                </div>
              </FormShell>
            </section>
          </div>

          {/* ---------------- Audit trail ---------------- */}
          <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
            <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
              <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Recent Activity — Last 20 Audit Events</h3>
              <p className="mt-0.5 text-[11px] text-cfo-muted">
                Every action you have taken in the workspace is recorded in the append-only audit log.
              </p>
            </header>
            {!logsRes.ok ? (
              <div className="p-4">
                <FinancialFailSafe source="Your audit trail" detail={logsRes.error} onRetryHref="/profile" />
              </div>
            ) : logsRes.data.length === 0 ? (
              <p className="px-4 py-6 text-center text-[12px] text-cfo-muted">
                No audit events recorded for your account yet.
              </p>
            ) : (
              <div className="overflow-x-auto print:overflow-visible">
                <table className="cfo-table w-full text-[11.5px] print:text-[9px]">
                  <thead>
                    <tr>
                      <th className="text-left">Timestamp</th>
                      <th className="text-left">Action</th>
                      <th className="text-left">Entity</th>
                      <th className="text-left">Entity ID</th>
                      <th className="text-left">IP</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logsRes.data.map((l) => (
                      <tr key={l.id}>
                        <td className="whitespace-nowrap tabular text-cfo-muted">{stamp(l.createdAt)}</td>
                        <td>
                          <span className="cfo-pill cfo-pill-blue font-mono text-[9.5px]">{l.action}</span>
                        </td>
                        <td className="text-[11px] font-semibold text-cfo-ink">{l.entityType}</td>
                        <td className="max-w-[220px] truncate font-mono text-[10px] text-cfo-muted" title={l.entityId}>
                          {l.entityId}
                        </td>
                        <td className="font-mono text-[10px] text-cfo-muted">{l.ipAddress ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return (first + last).toUpperCase() || 'U';
}

function day(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function stamp(d: Date): string {
  return d.toISOString().replace('T', ' ').slice(0, 16);
}
