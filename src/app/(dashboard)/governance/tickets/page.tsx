import type { Metadata } from 'next';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import DecisionForm from '@/components/forms/DecisionForm';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createTicketAction, decideTicketAction } from '@/actions/finance';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { moneyNGN, moneyUSD } from '@/lib/money';

export const metadata: Metadata = { title: 'Approval Tickets' };

const TYPES = ['ADVANCE_REQUEST', 'PAYMENT_REQUEST', 'EXPENSE_REQUEST', 'BANK_INSTRUCTION', 'OTHER'] as const;

export default async function TicketsPage() {
  const session = await requirePermissionOrRedirect('tickets.create');
  const canApprove = sessionCan(session, 'tickets.approve');

  const res = await runQuery(
    () => db.approvalTicket.findMany({
      orderBy: [{ status: 'asc' }, { requestedAt: 'desc' }],
      take: 150,
      select: {
        id: true, ticketRef: true, ticketType: true, title: true, description: true, amountNgn: true, amountUsd: true, status: true, decisionNote: true,
        requestedAt: true, decidedAt: true, requestedById: true,
        requestedBy: { select: { fullName: true } },
        decidedBy: { select: { fullName: true } },
      },
    }),
    'Tickets',
  );
  const pending = res.ok ? res.data.filter((t) => t.status === 'PENDING') : [];
  const others = res.ok ? res.data.filter((t) => t.status !== 'PENDING') : [];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Finance & Governance"
        title="Governance & Approval Tickets"
        description="Any staff member can raise a ticket for an advance, payment, expense or bank instruction. Approvers record a decision note; every decision is written to the immutable audit log."
      />
      {!res.ok ? (
        <DataUnavailable message="Approval tickets could not be loaded." detail={res.error} />
      ) : (
        <>
          <Section title="Open Tickets" description={`${pending.length} awaiting decision`}>
            {pending.length === 0 ? <p className="rounded-lg bg-cfo-green-soft px-3 py-2 text-[12px] font-semibold text-cfo-green">No open tickets.</p> : (
              <ul className="space-y-2">
                {pending.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-cfo-line bg-cfo-surface-2 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="text-[12px] font-bold text-cfo-ink">{t.ticketRef} · {t.title}</p>
                      <p className="text-[11px] text-cfo-muted">{t.ticketType.replaceAll('_', ' ')} · raised by {t.requestedBy.fullName} on {t.requestedAt.toLocaleDateString('en-GB')}{t.amountNgn ? ` · ${moneyNGN(t.amountNgn)}` : ''}{t.amountUsd ? ` · ${moneyUSD(t.amountUsd)}` : ''}</p>
                      {t.description && <p className="mt-0.5 text-[11px] text-cfo-muted">{t.description}</p>}
                    </div>
                    {canApprove ? <DecisionForm action={decideTicketAction} id={t.id} note rejectValue="REJECTED" rejectLabel="Reject" approveLabel="Approve" selfCaptured={t.requestedById === session.userId} /> : <span className="cfo-pill cfo-pill-orange">Pending</span>}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Create Ticket">
            <FormShell action={createTicketAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Ticket type">
                <Select name="ticketType" defaultValue="PAYMENT_REQUEST">{TYPES.map((t) => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}</Select>
              </Field>
              <Field label="Title"><TextInput name="title" required placeholder="Short summary of the request" /></Field>
              <Field label="Amount (NGN)"><TextInput name="amountNgn" type="number" step="0.01" min="0" /></Field>
              <Field label="Amount (USD)"><TextInput name="amountUsd" type="number" step="0.01" min="0" /></Field>
              <div className="sm:col-span-2 lg:col-span-4"><Field label="Description"><TextArea name="description" /></Field></div>
              <div className="flex items-end"><SubmitButton>Submit Ticket</SubmitButton></div>
            </FormShell>
          </Section>

          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Decision History</h3></header>
            <table className="cfo-table">
              <thead><tr><th>Ref</th><th>Type</th><th>Title</th><th className="text-right">Amount</th><th>Raised by</th><th>Decided by</th><th>Note</th><th>Status</th></tr></thead>
              <tbody>
                {others.length === 0 && <tr><td colSpan={8} className="py-6 text-center text-[12px] text-cfo-muted">No decided tickets yet.</td></tr>}
                {others.map((t) => (
                  <tr key={t.id}>
                    <td className="font-mono text-[11px] font-semibold">{t.ticketRef}</td>
                    <td className="text-[11px]">{t.ticketType.replaceAll('_', ' ')}</td>
                    <td>{t.title}</td>
                    <td className="cfo-num">{t.amountNgn ? moneyNGN(t.amountNgn) : t.amountUsd ? moneyUSD(t.amountUsd) : '—'}</td>
                    <td>{t.requestedBy.fullName}</td>
                    <td>{t.decidedBy?.fullName ?? '—'}</td>
                    <td className="text-[11px] text-cfo-muted">{t.decisionNote ?? '—'}</td>
                    <td><Pill status={t.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}
