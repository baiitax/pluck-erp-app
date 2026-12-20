import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import DecisionForm from '@/components/forms/DecisionForm';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createPieceRateSheetAction, decidePieceRateAction } from '@/actions/hr';
import { requireHrOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Piece-Rate Sheets' };

const TASK_TYPES = ['MILLING_CLEANING', 'SORTING_GRADING', 'BAGGING_LOADING', 'DISPATCH_HANDLING', 'FARM_HANDLING', 'REPAIR_MAINTENANCE', 'OTHER'] as const;
const DIVISIONS = ['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ'] as const;

export default async function HrPieceRatePage() {
  const session = await requireHrOrRedirect();
  const canCapture = sessionCan(session, 'hr.capture');
  const canApprove = sessionCan(session, 'hr.approve');

  const res = await runQuery(async () => {
    const [sheets, pending, employees] = await Promise.all([
      db.pieceRateWorkSheet.findMany({
        orderBy: [{ workDate: 'desc' }, { createdAt: 'desc' }],
        take: 120,
        select: {
          id: true, sheetRef: true, workDate: true, division: true, taskType: true, description: true, unitLabel: true,
          totalUnits: true, totalAmountNgn: true, status: true, createdById: true, payrollRunId: true, rejectionReason: true,
          createdBy: { select: { fullName: true } }, approvedBy: { select: { fullName: true } },
          journalEntry: { select: { entryRef: true } }, _count: { select: { lines: true } },
        },
      }),
      db.pieceRateWorkSheet.findMany({
        where: { status: 'PENDING' },
        orderBy: { workDate: 'asc' },
        select: { id: true, sheetRef: true, description: true, totalAmountNgn: true, workDate: true, createdById: true, createdBy: { select: { fullName: true } }, _count: { select: { lines: true } } },
      }),
      db.employee.findMany({ where: { employmentStatus: { notIn: ['TERMINATED', 'RESIGNED', 'RETIRED'] } }, orderBy: { fullName: 'asc' }, select: { id: true, employeeRef: true, fullName: true, pieceRateUnitRate: true } }),
    ]);
    return { sheets, pending, employees };
  }, 'Piece-rate sheets');

  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="HR & Payroll"
        title="Piece-Rate Gang Sheets"
        description="Daily gang sheets for casual and piece-rate labour. The sheet total is Σ units × rate from its lines — computed on the server, never typed in. Approval posts the labour cost to the sheet's bucket GL and credits wages clearing, so the cost is accrued once and picked up by the next payroll run."
      />
      {!res.ok ? (
        <DataUnavailable message="Piece-rate sheets could not be loaded." detail={res.error} />
      ) : (
        <>
          {canApprove && res.data.pending.length > 0 && (
            <section className="cfo-card overflow-x-auto print:overflow-visible">
              <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Awaiting approval</h3></header>
              <table className="cfo-table">
                <thead><tr><th>Ref</th><th>Work date</th><th>Description</th><th className="text-right">Workers</th><th className="text-right">Total</th><th>Captured by</th><th>Decision</th></tr></thead>
                <tbody>
                  {res.data.pending.map((p) => (
                    <tr key={p.id}>
                      <td className="font-mono text-[11px] font-semibold">{p.sheetRef}</td>
                      <td>{p.workDate.toLocaleDateString('en-GB')}</td>
                      <td className="max-w-[240px] truncate text-[11.5px]">{p.description}</td>
                      <td className="cfo-num">{p._count.lines}</td>
                      <td className="cfo-num"><Money value={p.totalAmountNgn} currency="NGN" className="font-bold" /></td>
                      <td className="text-[11px]">{p.createdBy.fullName}</td>
                      <td>
                        <DecisionForm
                          action={decidePieceRateAction}
                          id={p.id}
                          approveValue="APPROVED"
                          rejectValue="REJECTED"
                          note
                          selfCaptured={p.createdById === session.userId}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">All gang sheets</h3></header>
            <table className="cfo-table">
              <thead><tr><th>Ref</th><th>Date</th><th>Task</th><th>Division</th><th>Unit</th><th className="text-right">Units</th><th className="text-right">Amount</th><th>Status</th><th>Journal</th><th>Run</th></tr></thead>
              <tbody>
                {res.data.sheets.length === 0 && <tr><td colSpan={10} className="text-[11.5px] text-cfo-muted">No gang sheets captured yet.</td></tr>}
                {res.data.sheets.map((s) => (
                  <tr key={s.id}>
                    <td className="font-mono text-[11px] font-semibold">{s.sheetRef}</td>
                    <td>{s.workDate.toLocaleDateString('en-GB')}</td>
                    <td className="text-[11px]">{s.taskType.replaceAll('_', ' ')}</td>
                    <td className="text-[11px]">{s.division.replaceAll('_', ' ')}</td>
                    <td className="text-[11px]">{s.unitLabel}</td>
                    <td className="cfo-num">{Number(s.totalUnits).toFixed(2)}</td>
                    <td className="cfo-num font-bold"><Money value={s.totalAmountNgn} currency="NGN" /></td>
                    <td><Pill status={s.status} />{s.rejectionReason && <span className="block text-[10px] text-cfo-muted">{s.rejectionReason}</span>}</td>
                    <td className="font-mono text-[10.5px]">{s.journalEntry?.entryRef ?? '—'}</td>
                    <td className="text-[10.5px]">{s.payrollRunId ? 'Paid in run' : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {canCapture && (
            <section className="cfo-card p-4">
              <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Capture a gang sheet</h3>
              <FormShell action={createPieceRateSheetAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Work date"><TextInput name="workDate" type="date" defaultValue={today} required /></Field>
                <Field label="Division">
                  <Select name="division" defaultValue="AGRO_EXPORT">{DIVISIONS.map((d) => <option key={d} value={d}>{d.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Task type">
                  <Select name="taskType" defaultValue="MILLING_CLEANING">{TASK_TYPES.map((t) => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Unit label"><TextInput name="unitLabel" defaultValue="BAG" required /></Field>
                <div className="sm:col-span-2 lg:col-span-4"><Field label="Description"><TextArea name="description" required placeholder="Grading and bagging, Line 2" /></Field></div>
                <Field label="Worker 1">
                  <Select name="lineEmployeeId" defaultValue="">
                    <option value="">—</option>
                    {res.data.employees.map((e) => <option key={e.id} value={e.id}>{e.employeeRef} — {e.fullName}</option>)}
                  </Select>
                </Field>
                <Field label="Units 1"><TextInput name="lineUnits" type="number" step="0.001" min="0" defaultValue="0" /></Field>
                <Field label="Rate 1 (NGN/unit)"><TextInput name="lineRate" type="number" step="0.0001" min="0" defaultValue="0" /></Field>
                <div className="hidden lg:block" />
                <Field label="Worker 2">
                  <Select name="lineEmployeeId" defaultValue="">
                    <option value="">—</option>
                    {res.data.employees.map((e) => <option key={e.id} value={e.id}>{e.employeeRef} — {e.fullName}</option>)}
                  </Select>
                </Field>
                <Field label="Units 2"><TextInput name="lineUnits" type="number" step="0.001" min="0" defaultValue="0" /></Field>
                <Field label="Rate 2 (NGN/unit)"><TextInput name="lineRate" type="number" step="0.0001" min="0" defaultValue="0" /></Field>
                <div className="hidden lg:block" />
                <Field label="Worker 3">
                  <Select name="lineEmployeeId" defaultValue="">
                    <option value="">—</option>
                    {res.data.employees.map((e) => <option key={e.id} value={e.id}>{e.employeeRef} — {e.fullName}</option>)}
                  </Select>
                </Field>
                <Field label="Units 3"><TextInput name="lineUnits" type="number" step="0.001" min="0" defaultValue="0" /></Field>
                <Field label="Rate 3 (NGN/unit)"><TextInput name="lineRate" type="number" step="0.0001" min="0" defaultValue="0" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Capture Sheet</SubmitButton></div>
              </FormShell>
            </section>
          )}
        </>
      )}
    </div>
  );
}
