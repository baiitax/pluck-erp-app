import type { Metadata } from 'next';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import DecisionForm from '@/components/forms/DecisionForm';
import { approveCleaningLogAction } from '@/actions/factory';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat, pct } from '@/lib/money';

export const metadata: Metadata = { title: 'Approve Cleaning Logs' };

export default async function ApproveCleaningPage() {
  const session = await requirePermissionOrRedirect('cleaning.approve');
  const res = await runQuery(
    () => db.dailyCleaningLog.findMany({
      orderBy: [{ productionDate: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true, logRef: true, productionDate: true, rawUsedKg: true, cleanOutputKg: true, unseenLossKg: true, status: true, recordedById: true,
        product: { select: { legacyCode: true, name: true } }, recordedBy: { select: { fullName: true } },
      },
    }),
    'ApproveCleaning',
  );
  const pending = res.ok ? res.data.filter((l) => l.status === 'SUBMITTED') : [];
  const decided = res.ok ? res.data.filter((l) => l.status !== 'SUBMITTED').slice(-12).reverse() : [];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Milling & Warehouse"
        title="Cleaning Log Approval"
        description="Approval consumes RAW, produces CLEAN and posts every by-product to WASTE with its grade. Rejection cancels the log without touching stock."
      />
      {!res.ok ? (
        <DataUnavailable message="Cleaning approval queue could not be loaded." detail={res.error} />
      ) : (
        <>
          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <header className="flex items-center justify-between border-b border-cfo-line px-4 py-3">
              <h3 className="text-[13px] font-bold text-cfo-ink">Submitted — Awaiting Sign-Off</h3>
              <span className="cfo-pill cfo-pill-orange">{pending.length} awaiting</span>
            </header>
            <table className="cfo-table">
              <thead><tr><th>Ref</th><th>Date</th><th>Product</th><th className="text-right">Raw</th><th className="text-right">Clean</th><th className="text-right">Yield</th><th className="text-right">Unseen</th><th>Recorded by</th><th>Decision</th></tr></thead>
              <tbody>
                {pending.length === 0 && <tr><td colSpan={9} className="py-8 text-center text-[12px] text-cfo-muted">Queue is clear.</td></tr>}
                {pending.map((l) => (
                  <tr key={l.id}>
                    <td className="font-mono text-[11px] font-semibold">{l.logRef}</td>
                    <td>{l.productionDate.toLocaleDateString('en-GB')}</td>
                    <td>{l.product.legacyCode} · {l.product.name}</td>
                    <td className="cfo-num">{kgFormat(l.rawUsedKg)}</td>
                    <td className="cfo-num">{kgFormat(l.cleanOutputKg)}</td>
                    <td className="cfo-num">{pct(l.cleanOutputKg, l.rawUsedKg, 2)}</td>
                    <td className="cfo-num">{kgFormat(l.unseenLossKg)}</td>
                    <td>{l.recordedBy.fullName}</td>
                    <td><DecisionForm action={approveCleaningLogAction} id={l.id} rejectValue="CANCELLED" rejectLabel="Cancel" selfCaptured={l.recordedById === session.userId} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Recent Decisions</h3></header>
            <table className="cfo-table">
              <thead><tr><th>Ref</th><th>Date</th><th>Product</th><th className="text-right">Raw</th><th className="text-right">Clean</th><th>Status</th></tr></thead>
              <tbody>
                {decided.map((l) => (
                  <tr key={l.id}>
                    <td className="font-mono text-[11px]">{l.logRef}</td>
                    <td>{l.productionDate.toLocaleDateString('en-GB')}</td>
                    <td>{l.product.legacyCode} · {l.product.name}</td>
                    <td className="cfo-num">{kgFormat(l.rawUsedKg)}</td>
                    <td className="cfo-num">{kgFormat(l.cleanOutputKg)}</td>
                    <td><Pill status={l.status} /></td>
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
