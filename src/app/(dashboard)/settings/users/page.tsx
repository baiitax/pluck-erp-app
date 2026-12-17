import type { Metadata } from 'next';
import { BsPersonPlus } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Section from '@/components/ui/Section';
import FormShell from '@/components/forms/FormShell';
import DecisionForm from '@/components/forms/DecisionForm';
import { Field, Select, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createUserAction, toggleUserActiveAction } from '@/actions/admin';
import { requireFinanceOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { ROLE_LABEL } from '@/lib/rbac';

export const metadata: Metadata = { title: 'Users & Audit Log' };

export default async function UsersPage({ searchParams }: { searchParams: Promise<{ auditPage?: string }> }) {
  const session = await requireFinanceOrRedirect();
  const canViewAudit = sessionCan(session, 'reports.audit_view');
  const sp = await searchParams;
  const auditPage = Math.max(0, Number(sp.auditPage ?? '0') || 0);
  const PAGE = 25;

  const res = await runQuery(async () => {
    const [users, audit, auditCount] = await Promise.all([
      db.user.findMany({
        orderBy: [{ role: 'asc' }, { fullName: 'asc' }],
        select: { id: true, staffCode: true, fullName: true, email: true, phone: true, role: true, isActive: true, createdAt: true },
      }),
      canViewAudit
        ? db.auditLog.findMany({
            orderBy: { createdAt: 'desc' },
            skip: auditPage * PAGE,
            take: PAGE,
            select: { id: true, entityType: true, entityId: true, action: true, actorRole: true, createdAt: true, actor: { select: { fullName: true } }, afterJson: true },
          })
        : Promise.resolve([]),
      canViewAudit ? db.auditLog.count() : Promise.resolve(0),
    ]);
    return { users, audit, auditCount };
  }, 'Users');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Settings & Administration"
        title="Users, Roles & Audit Log"
        description="Role-based access control across DIRECTOR, CFO, HOD and OPERATIONS_STAFF. Financial audit events are shown below; transaction coverage is still being verified."
      />
      {!res.ok ? (
        <DataUnavailable message="User administration could not be loaded." detail={res.error} />
      ) : (
        <>
          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Users</h3></header>
            <table className="cfo-table">
              <thead><tr><th>Staff code</th><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Created</th><th></th></tr></thead>
              <tbody>
                {res.data.users.map((u) => (
                  <tr key={u.id}>
                    <td className="font-mono text-[11px]">{u.staffCode}</td>
                    <td className="font-semibold">{u.fullName}{u.id === session.userId && <span className="ml-1.5 cfo-pill cfo-pill-blue">You</span>}</td>
                    <td className="text-[11.5px]">{u.email}</td>
                    <td><span className={`cfo-pill ${u.role === 'DIRECTOR' ? 'cfo-pill-blue' : u.role === 'CFO' ? 'cfo-pill-green' : 'cfo-pill-slate'}`}>{ROLE_LABEL[u.role]}</span></td>
                    <td><span className={`cfo-pill ${u.isActive ? 'cfo-pill-green' : 'cfo-pill-red'}`}>{u.isActive ? 'Active' : 'Inactive'}</span></td>
                    <td>{u.createdAt.toLocaleDateString('en-GB')}</td>
                    <td>{u.id !== session.userId && <DecisionForm action={toggleUserActiveAction} id={u.id} name="action" approveValue="TOGGLE" approveLabel={u.isActive ? 'Deactivate' : 'Activate'} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <Section title="Create User" description="New users must change their initial password at first sign-in.">
            <FormShell action={createUserAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Staff code"><TextInput name="staffCode" required placeholder="PLK-EMP-0005" /></Field>
              <Field label="Full name"><TextInput name="fullName" required /></Field>
              <Field label="Email"><TextInput name="email" type="email" required /></Field>
              <Field label="Phone"><TextInput name="phone" /></Field>
              <Field label="Role">
                <Select name="role" defaultValue="OPERATIONS_STAFF">
                  <option value="DIRECTOR">{ROLE_LABEL.DIRECTOR}</option>
                  <option value="CFO">{ROLE_LABEL.CFO}</option>
                  <option value="HOD">{ROLE_LABEL.HOD}</option>
                  <option value="OPERATIONS_STAFF">{ROLE_LABEL.OPERATIONS_STAFF}</option>
                </Select>
              </Field>
              <Field label="Initial password" hint="Minimum 8 characters"><TextInput name="password" type="password" minLength={8} required /></Field>
              <div className="flex items-end"><SubmitButton><BsPersonPlus size={13} aria-hidden /> Create User</SubmitButton></div>
            </FormShell>
          </Section>

          {canViewAudit && (
            <section className="cfo-card overflow-x-auto print:overflow-visible">
              <header className="flex items-center justify-between border-b border-cfo-line px-4 py-3">
                <div>
                  <h3 className="text-[13px] font-bold text-cfo-ink">Immutable Audit Log</h3>
                  <p className="text-[11px] text-cfo-muted">{res.data.auditCount.toLocaleString()} events · append-only, enforced by PostgreSQL triggers</p>
                </div>
                <div className="flex gap-1.5">
                  {auditPage > 0 && <a href={`/settings/users?auditPage=${auditPage - 1}`} className="rounded-lg border border-cfo-line bg-white px-3 py-1.5 text-[11px] font-semibold text-cfo-ink">← Newer</a>}
                  {(auditPage + 1) * PAGE < res.data.auditCount && <a href={`/settings/users?auditPage=${auditPage + 1}`} className="rounded-lg border border-cfo-line bg-white px-3 py-1.5 text-[11px] font-semibold text-cfo-ink">Older →</a>}
                </div>
              </header>
              <div className="overflow-x-auto print:overflow-visible">
              <table className="cfo-table">
                <thead><tr><th>When</th><th>Actor</th><th>Role</th><th>Entity</th><th>Action</th><th>Detail</th></tr></thead>
                <tbody>
                  {res.data.audit.map((a) => (
                    <tr key={a.id}>
                      <td className="whitespace-nowrap text-[11px]">{a.createdAt.toLocaleString('en-GB')}</td>
                      <td>{a.actor?.fullName ?? "System"}</td>
                      <td className="text-[11px]">{a.actorRole}</td>
                      <td><span className="cfo-pill cfo-pill-slate">{a.entityType}</span></td>
                      <td className="font-semibold text-[11.5px]">{a.action}</td>
                      <td className="max-w-[360px] truncate font-mono text-[10.5px] text-cfo-muted">{a.afterJson ? JSON.stringify(a.afterJson) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
