'use client';

import { useMemo, useState } from 'react';
import { BsPlusCircle } from 'react-icons/bs';

import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SlideOverDrawer from '@/components/ui/SlideOverDrawer';
import {
  approveAccountingInvoiceAction,
  approveBudgetAction,
  approveManualJournalAction,
  approveVendorBillAction,
  batchAcceptSuggestedMatchesAction,
  categorizeFeedLineAction,
  completeBankReconciliationAction,
  createAccountingInvoiceAction,
  createBankFeedRuleAction,
  createBudgetAction,
  createCustomerCreditNoteAction,
  createGlAccountAction,
  createManualJournalAction,
  createRecurringTemplateAction,
  createVendorBillAction,
  createVendorCreditNoteAction,
  excludeFeedLineAction,
  importBankStatementAction,
  matchFeedLineAction,
  payVendorBillsAction,
  recordBankTransferAction,
  recordInvoiceReceiptAction,
  rejectManualJournalAction,
  reversePostedJournalAction,
  runAutoReversalsAction,
  runRecurringTemplatesAction,
  saveBankReconciliationAction,
  undoCategorizeFeedLineAction,
  type AccountingActionState,
} from '@/actions/accounting';

// ---------------------------------------------------------------------------
//  Shared bits
// ---------------------------------------------------------------------------

export interface GlAccountOption { id: string; accountCode: string; name: string; accountType: string; isControlAccount: boolean }
export interface TaxCodeOption { id: string; code: string; name: string; taxKind: string; ratePct: string }
export interface PartyOption { id: string; label: string }

function TriggerButton({ label, onClick, variant = 'default' }: { label: string; onClick: () => void; variant?: 'default' | 'dark' }) {
  const cls = variant === 'dark'
    ? 'inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#111C09] px-3.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#1E3110]'
    : 'inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50';
  return (
    <button type="button" onClick={onClick} className={cls}>
      <BsPlusCircle size={13} aria-hidden /> {label}
    </button>
  );
}

const today = (): string => new Date().toISOString().slice(0, 10);

/** A dynamic multi-line editor shared by journals, bills and invoices. */
export interface LineDraft {
  glAccountId: string;
  description: string;
  qty: string;
  unitPrice: string;
  division: string;
  vatTaxCodeId: string;
  whtTaxCodeId: string;
  debit: string;
  credit: string;
}

export const emptyLine = (division = 'CORPORATE_HQ'): LineDraft => ({
  glAccountId: '', description: '', qty: '1', unitPrice: '', division,
  vatTaxCodeId: '', whtTaxCodeId: '', debit: '', credit: '',
});

function AccountSelect({
  accounts, value, onChange, name = 'glAccountId', allowControls = true,
}: {
  accounts: GlAccountOption[]; value: string; onChange?: (v: string) => void; name?: string; allowControls?: boolean;
}) {
  return (
    <Select
      name={name}
      required
      value={onChange ? value : undefined}
      defaultValue={onChange ? undefined : value}
      onChange={onChange ? (e) => onChange(e.target.value) : undefined}
      className="w-full"
    >
      <option value="">Select account…</option>
      {accounts.filter((a) => allowControls || !a.isControlAccount).map((a) => (
        <option key={a.id} value={a.id}>
          {a.accountCode} · {a.name}{a.isControlAccount ? ' (control)' : ''}
        </option>
      ))}
    </Select>
  );
}

// ---------------------------------------------------------------------------
//  1. NEW MANUAL JOURNAL
// ---------------------------------------------------------------------------

export function NewJournalDrawer({
  accounts, canApprove,
}: {
  accounts: GlAccountOption[]; canApprove: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<LineDraft[]>([emptyLine(), emptyLine()]);
  const [autoReverse, setAutoReverse] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);

  const totals = useMemo(() => {
    const debit = lines.reduce((s, l) => s + Number(l.debit || 0), 0);
    const credit = lines.reduce((s, l) => s + Number(l.credit || 0), 0);
    return { debit, credit, balanced: Math.abs(debit - credit) < 0.005 && debit > 0 };
  }, [lines]);

  const update = (i: number, patch: Partial<LineDraft>) => setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  return (
    <>
      <TriggerButton label="New journal" onClick={() => setOpen(true)} variant="dark" />
      <SlideOverDrawer
        open={open}
        onClose={() => setOpen(false)}
        title="New manual journal"
        subtitle="Maker-checker: the ACCOUNTANT submits for approval; the CFO or Director posts it."
        width="2xl"
      >
        <FormShell action={createManualJournalAction} onSuccess={() => setOpen(false)} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Posting date">
              <TextInput name="entryDate" type="date" required defaultValue={today()} />
            </Field>
            <Field label="Journal type">
              <Select name="journalType" defaultValue="MANUAL_GENERAL">
                {['MANUAL_GENERAL', 'ADJUSTING', 'REVERSING', 'RECURRING', 'OPENING_BALANCE', 'CLOSING_YEAR_END'].map((t) => (
                  <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>
                ))}
              </Select>
            </Field>
            <Field label="Division">
              <Select name="division" defaultValue="CORPORATE_HQ">
                <option value="CORPORATE_HQ">Corporate HQ</option>
                <option value="AGRO_EXPORT">Agro Export</option>
                <option value="POULTRY_FARM">Poultry Farm</option>
              </Select>
            </Field>
          </div>

          <Field label="Memo" hint="Visible on the ledger line and the audit trail.">
            <TextInput name="memo" required minLength={4} placeholder="e.g. Accrue January diesel consumption" />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Reference (optional)">
              <TextInput name="referenceNo" placeholder="Vendor invoice / memo ref" />
            </Field>
            <Field label="Attachment URL (optional)">
              <TextInput name="attachmentUrl" placeholder="https://…" />
            </Field>
          </div>

          <div className="rounded-xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-200 bg-[#F5F7F4] px-3 py-2">
              <h3 className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#2C4418]">Journal lines</h3>
              <button type="button" onClick={() => setLines((p) => [...p, emptyLine()])} className="text-[11.5px] font-bold text-[#0C8838] hover:underline">+ Add line</button>
            </div>
            <div className="divide-y divide-slate-100">
              {lines.map((l, i) => (
                <div key={i} className="grid grid-cols-12 gap-2 px-3 py-2.5">
                  <div className="col-span-12 sm:col-span-5">
                    <AccountSelect accounts={accounts} value={l.glAccountId} onChange={(v) => update(i, { glAccountId: v })} />
                  </div>
                  <div className="col-span-6 sm:col-span-2">
                    <Select value={l.division} onChange={(e) => update(i, { division: e.target.value })} name="lineDivision">
                      <option value="CORPORATE_HQ">Corp HQ</option>
                      <option value="AGRO_EXPORT">Agro Export</option>
                      <option value="POULTRY_FARM">Poultry Farm</option>
                    </Select>
                  </div>
                  <div className="col-span-6 sm:col-span-2">
                    <TextInput name="debit" type="number" step="0.01" min="0" placeholder="Debit" value={l.debit} onChange={(e) => update(i, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} />
                  </div>
                  <div className="col-span-6 sm:col-span-2">
                    <TextInput name="credit" type="number" step="0.01" min="0" placeholder="Credit" value={l.credit} onChange={(e) => update(i, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} />
                  </div>
                  <div className="col-span-6 sm:col-span-1 flex items-center">
                    <TextInput name="lineMemo" placeholder="Memo" value={l.description} onChange={(e) => update(i, { description: e.target.value })} />
                  </div>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between border-t border-slate-200 bg-[#F5F7F4] px-3 py-2 text-[12px]">
              <span className="font-semibold text-slate-600">Debits ₦{totals.debit.toFixed(2)} · Credits ₦{totals.credit.toFixed(2)}</span>
              <span className={totals.balanced ? 'font-bold text-cfo-green' : 'font-bold text-cfo-red'}>
                {totals.balanced ? 'Balanced ✓' : `Out by ₦${(totals.debit - totals.credit).toFixed(2)}`}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex items-center gap-2 text-[12.5px] font-medium text-slate-700">
              <input type="checkbox" name="isAutoReversing" checked={autoReverse} onChange={(e) => setAutoReverse(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-[#0C8838]" />
              Auto-reverse the journal
            </label>
            {autoReverse && (
              <Field label="Auto-reverse date">
                <TextInput name="autoReverseDate" type="date" required />
              </Field>
            )}
          </div>

          {canApprove && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3">
              <label className="flex items-center gap-2 text-[12.5px] font-semibold text-amber-900">
                <input type="checkbox" name="postImmediately" className="h-4 w-4 rounded border-amber-300 text-[#0C8838]" />
                Post immediately (CFO / DIRECTOR — skips the approval queue)
              </label>
              <label className="mt-2 flex items-center gap-2 text-[12.5px] font-semibold text-amber-900">
                <input type="checkbox" name="allowControlAccountOverride" checked={overrideOpen} onChange={(e) => setOverrideOpen(e.target.checked)} className="h-4 w-4 rounded border-amber-300 text-[#0C8838]" />
                Override the control-account guard
              </label>
              {overrideOpen && (
                <div className="mt-2">
                  <Field label="Override reason (recorded in the audit log)">
                    <TextArea name="overrideReason" required rows={2} placeholder="Why is a manual entry to a control account necessary?" />
                  </Field>
                </div>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={!totals.balanced}
            className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[13px] font-bold text-white transition-colors hover:bg-[#1E3110] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {canApprove ? 'Save journal' : 'Submit journal for approval'}
          </button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

// ---------------------------------------------------------------------------
//  2. APPROVE / REJECT / REVERSE JOURNAL (inline row buttons)
// ---------------------------------------------------------------------------

export function ApproveJournalForm({ journalEntryId }: { journalEntryId: string }) {
  return (
    <FormShell action={approveManualJournalAction} className="inline">
      <input type="hidden" name="journalEntryId" value={journalEntryId} />
      <button type="submit" className="inline-flex h-7 items-center rounded-md bg-cfo-green px-2.5 text-[11px] font-bold text-white hover:bg-cfo-green/90">
        Approve
      </button>
    </FormShell>
  );
}

export function RejectJournalDrawer({ journalEntryId, entryRef }: { journalEntryId: string; entryRef: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-7 items-center rounded-md border border-cfo-red/40 px-2.5 text-[11px] font-bold text-cfo-red hover:bg-cfo-red-soft">
        Reject
      </button>
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title={`Reject journal ${entryRef}`} subtitle="A rejected journal is never posted; the maker corrects and resubmits.">
        <FormShell action={rejectManualJournalAction} onSuccess={() => setOpen(false)} className="space-y-3">
          <input type="hidden" name="journalEntryId" value={journalEntryId} />
          <Field label="Reason"><TextArea name="reason" required minLength={4} rows={3} placeholder="Why is the journal rejected?" /></Field>
          <button type="submit" className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-cfo-red px-4 text-[12.5px] font-bold text-white">Reject journal</button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

export function ReverseJournalDrawer({ journalEntryId, entryRef }: { journalEntryId: string; entryRef: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-7 items-center rounded-md border border-slate-300 px-2.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50">
        Reverse
      </button>
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title={`Reverse journal ${entryRef}`} subtitle="Creates a mirror journal that exactly inverts every line.">
        <FormShell action={reversePostedJournalAction} onSuccess={() => setOpen(false)} className="space-y-3">
          <input type="hidden" name="journalEntryId" value={journalEntryId} />
          <Field label="Reversal date"><TextInput name="reversalDate" type="date" required defaultValue={today()} /></Field>
          <Field label="Reason"><TextArea name="reason" required minLength={4} rows={3} placeholder="Why is the journal being reversed?" /></Field>
          <button type="submit" className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[12.5px] font-bold text-white">Post reversal</button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

export function RunAutoReversalsButton() {
  return (
    <FormShell action={runAutoReversalsAction}>
      <button type="submit" className="inline-flex h-9 items-center rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 hover:bg-slate-50">
        Run due auto-reversals
      </button>
    </FormShell>
  );
}

export function RunRecurringButton() {
  return (
    <FormShell action={runRecurringTemplatesAction}>
      <button type="submit" className="inline-flex h-9 items-center rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 hover:bg-slate-50">
        Generate recurring journals
      </button>
    </FormShell>
  );
}

// ---------------------------------------------------------------------------
//  3. RECURRING TEMPLATE DRAWER
// ---------------------------------------------------------------------------

export function NewRecurringTemplateDrawer({ accounts }: { accounts: GlAccountOption[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <TriggerButton label="New recurring template" onClick={() => setOpen(true)} />
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="New recurring journal template" subtitle="A fixed monthly / quarterly journal the CFO generates with one click.">
        <FormShell action={createRecurringTemplateAction} onSuccess={() => setOpen(false)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Template name"><TextInput name="templateName" required minLength={4} placeholder="e.g. Monthly office rent" /></Field>
          <Field label="Frequency">
            <Select name="frequency" defaultValue="MONTHLY">
              {['WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUALLY'].map((f) => <option key={f} value={f}>{f}</option>)}
            </Select>
          </Field>
          <Field label="First run date"><TextInput name="startDate" type="date" required defaultValue={today()} /></Field>
          <Field label="End date (optional)"><TextInput name="endDate" type="date" /></Field>
          <Field label="Debit account"><AccountSelect accounts={accounts} name="debitAccountId" value="" /></Field>
          <Field label="Credit account"><AccountSelect accounts={accounts} name="creditAccountId" value="" /></Field>
          <Field label="Amount (₦)"><TextInput name="amount" type="number" step="0.01" min="0.01" required /></Field>
          <Field label="Division">
            <Select name="division" defaultValue="CORPORATE_HQ">
              <option value="CORPORATE_HQ">Corporate HQ</option><option value="AGRO_EXPORT">Agro Export</option><option value="POULTRY_FARM">Poultry Farm</option>
            </Select>
          </Field>
          <div className="sm:col-span-2">
            <Field label="Memo"><TextInput name="memo" placeholder="Line memo on each generated journal" /></Field>
          </div>
          <div className="sm:col-span-2">
            <button type="submit" className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[13px] font-bold text-white">Save template</button>
          </div>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

// ---------------------------------------------------------------------------
//  4. CHART OF ACCOUNTS — new account + toggle
// ---------------------------------------------------------------------------

export function NewGlAccountDrawer() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <TriggerButton label="New account" onClick={() => setOpen(true)} variant="dark" />
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="New GL account" subtitle="The seeded IFRS chart is locked; custom accounts are added alongside it.">
        <FormShell action={createGlAccountAction} onSuccess={() => setOpen(false)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Account code" hint="4 digits — e.g. 5320"><TextInput name="accountCode" required pattern="[0-9]{4}" placeholder="5320" /></Field>
          <Field label="Account name"><TextInput name="name" required minLength={3} placeholder="e.g. Packaging Materials" /></Field>
          <Field label="Account type">
            <Select name="accountType" defaultValue="EXPENSE" required>
              {['ASSET', 'CONTRA_ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'].map((t) => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}
            </Select>
          </Field>
          <Field label="Division">
            <Select name="division" defaultValue="CORPORATE_HQ">
              <option value="CORPORATE_HQ">Corporate HQ</option><option value="AGRO_EXPORT">Agro Export</option><option value="POULTRY_FARM">Poultry Farm</option>
            </Select>
          </Field>
          <Field label="Detail type"><TextInput name="detailType" placeholder="General" defaultValue="General" /></Field>
          <Field label="Description"><TextInput name="description" placeholder="What is this account for?" /></Field>
          <div className="sm:col-span-2">
            <button type="submit" className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[13px] font-bold text-white">Create account</button>
          </div>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

// ---------------------------------------------------------------------------
//  5. BANK FEED — import CSV, categorize, match
// ---------------------------------------------------------------------------

export function ImportStatementDrawer({ banks }: { banks: Array<{ id: string; label: string }> }) {
  const [open, setOpen] = useState(false);
  const [map, setMap] = useState({ date: 'Date', description: 'Description', reference: 'Reference', debit: 'Debit', credit: 'Credit', amount: '', balance: 'Balance' });
  return (
    <>
      <TriggerButton label="Import statement CSV" onClick={() => setOpen(true)} variant="dark" />
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="Import bank statement CSV" subtitle="Paste the statement CSV (with a header row). Each uploaded file is fingerprinted so a re-upload never double-counts." width="2xl">
        <FormShell action={importBankStatementAction} onSuccess={() => setOpen(false)} className="space-y-3">
          <Field label="Bank account">
            <Select name="bankAccountId" required defaultValue="">
              <option value="" disabled>Select bank account…</option>
              {banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            </Select>
          </Field>
          <Field label="File name (for the audit trail)"><TextInput name="fileName" placeholder="zenith-nov-2026.csv" /></Field>

          <div className="rounded-xl border border-slate-200 p-3">
            <h3 className="mb-2 text-[11px] font-bold uppercase tracking-[0.08em] text-[#2C4418]">Column map (header names in your CSV)</h3>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(['date', 'description', 'reference', 'balance', 'debit', 'credit', 'amount'] as const).map((k) => (
                <label key={k} className="flex flex-col gap-1">
                  <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">{k}</span>
                  <input
                    className="h-8 rounded-md border border-slate-200 px-2 text-[12px]"
                    value={map[k]}
                    onChange={(e) => setMap((p) => ({ ...p, [k]: e.target.value }))}
                    placeholder={k === 'amount' ? 'Signed amount' : k}
                  />
                </label>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-slate-500">Use either <strong>Debit + Credit</strong> columns or a single signed <strong>Amount</strong> column.</p>
            <input type="hidden" name="columnMap" value={JSON.stringify({ date: map.date, description: map.description, reference: map.reference || undefined, debit: map.debit || undefined, credit: map.credit || undefined, amount: map.amount || undefined, balance: map.balance || undefined })} />
          </div>

          <Field label="Statement CSV" hint="Paste in the file contents — first line is the header.">
            <TextArea name="csvText" required rows={8} placeholder={'Date,Description,Reference,Debit,Credit,Balance\n01/11/2026,NIP CHARGE,FEE001,300.00,0,100000.00'} />
          </Field>

          <button type="submit" className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[13px] font-bold text-white">Import statement</button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

export function CategorizeFeedLineDrawer({
  feedLineId, description, direction, amount, accounts, taxCodes,
}: {
  feedLineId: string; description: string; direction: string; amount: string;
  accounts: GlAccountOption[]; taxCodes: TaxCodeOption[];
}) {
  const [open, setOpen] = useState(false);
  const [legs, setLegs] = useState<Array<{ glAccountId: string; amount: string; division: string; memo: string }>>([
    { glAccountId: '', amount, division: 'CORPORATE_HQ', memo: description.slice(0, 80) },
  ]);
  const [vat, setVat] = useState('');
  const total = legs.reduce((s, l) => s + Number(l.amount || 0), 0) + Number(vat || 0);
  const diff = Number(amount) - total;
  const update = (i: number, patch: Partial<typeof legs[number]>) => setLegs((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-7 items-center rounded-md bg-[#111C09] px-2.5 text-[11px] font-bold text-white hover:bg-[#1E3110]">
        Categorize
      </button>
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="Categorize bank feed line" subtitle={`${direction} ₦${amount} · ${description}`} width="2xl">
        <FormShell action={categorizeFeedLineAction} onSuccess={() => setOpen(false)} className="space-y-3">
          <input type="hidden" name="feedLineId" value={feedLineId} />
          <div className="rounded-lg border border-slate-200 bg-[#F5F7F4] p-3 text-[12.5px]">
            <p className="font-semibold text-slate-700">{description}</p>
            <p className="text-slate-500">{direction} · <span className="num font-bold tabular-nums">₦{amount}</span></p>
          </div>

          <div className="space-y-2">
            {legs.map((l, i) => (
              <div key={i} className="grid grid-cols-12 gap-2">
                <div className="col-span-12 sm:col-span-5"><AccountSelect accounts={accounts} value={l.glAccountId} onChange={(v) => update(i, { glAccountId: v })} allowControls={false} /></div>
                <div className="col-span-4 sm:col-span-2"><TextInput name="amount" type="number" step="0.01" min="0" placeholder="Amount" value={l.amount} onChange={(e) => update(i, { amount: e.target.value })} /></div>
                <div className="col-span-4 sm:col-span-2">
                  <Select name="lineDivision" value={l.division} onChange={(e) => update(i, { division: e.target.value })}>
                    <option value="CORPORATE_HQ">Corp HQ</option><option value="AGRO_EXPORT">Agro Export</option><option value="POULTRY_FARM">Poultry Farm</option>
                  </Select>
                </div>
                <div className="col-span-4 sm:col-span-3"><TextInput name="lineMemo" placeholder="Memo" value={l.memo} onChange={(e) => update(i, { memo: e.target.value })} /></div>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => setLegs((p) => [...p, { glAccountId: '', amount: '', division: 'CORPORATE_HQ', memo: '' }])} className="text-[11.5px] font-bold text-[#0C8838] hover:underline">+ Split into another line</button>

          <div className="grid grid-cols-2 gap-3 border-t border-slate-200 pt-3">
            <Field label="VAT amount (optional)"><TextInput name="vatAmount" type="number" step="0.01" min="0" value={vat} onChange={(e) => setVat(e.target.value)} /></Field>
            <Field label="VAT tax code">
              <Select name="vatTaxCodeId" defaultValue="">
                <option value="">None</option>
                {taxCodes.filter((t) => t.taxKind.startsWith('VAT')).map((t) => <option key={t.id} value={t.id}>{t.code} — {t.name}</option>)}
              </Select>
            </Field>
          </div>

          <div className={`rounded-lg px-3 py-2 text-[12px] font-semibold ${Math.abs(diff) < 0.005 ? 'bg-cfo-green-soft text-cfo-green' : 'bg-cfo-red-soft text-cfo-red'}`}>
            {Math.abs(diff) < 0.005 ? 'Split is exact ✓' : `Split is out by ₦${diff.toFixed(2)} — must total the line amount ₦${amount}`}
          </div>

          <button type="submit" disabled={Math.abs(diff) >= 0.005} className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[12.5px] font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">
            Post journal
          </button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

export function MatchFeedLineButton({ feedLineId, bankTransactionId, confidencePct }: { feedLineId: string; bankTransactionId: string; confidencePct: number }) {
  return (
    <FormShell action={matchFeedLineAction} className="inline">
      <input type="hidden" name="feedLineId" value={feedLineId} />
      <input type="hidden" name="bankTransactionId" value={bankTransactionId} />
      <button type="submit" className="inline-flex h-7 items-center gap-1 rounded-md bg-cfo-green px-2.5 text-[11px] font-bold text-white hover:bg-cfo-green/90">
        Match {confidencePct}%
      </button>
    </FormShell>
  );
}

export function BatchAcceptMatchesButton() {
  return (
    <FormShell action={batchAcceptSuggestedMatchesAction}>
      <button type="submit" className="inline-flex h-9 items-center rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 hover:bg-slate-50">
        Batch accept ≥90% matches
      </button>
    </FormShell>
  );
}

export function ExcludeFeedLineButton({ feedLineId }: { feedLineId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-7 items-center rounded-md border border-slate-300 px-2.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50">Exclude</button>
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="Exclude statement line" subtitle="Excluded lines are hidden from the review queue but kept for audit.">
        <FormShell action={excludeFeedLineAction} onSuccess={() => setOpen(false)} className="space-y-3">
          <input type="hidden" name="feedLineId" value={feedLineId} />
          <Field label="Reason"><TextArea name="reason" required minLength={3} rows={3} placeholder="e.g. Duplicate of a statement line already in the ERP" /></Field>
          <button type="submit" className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[12.5px] font-bold text-white">Exclude line</button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

export function UndoCategorizeButton({ feedLineId }: { feedLineId: string }) {
  return (
    <FormShell action={undoCategorizeFeedLineAction} className="inline">
      <input type="hidden" name="feedLineId" value={feedLineId} />
      <button type="submit" className="inline-flex h-7 items-center rounded-md border border-slate-300 px-2.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50">Undo</button>
    </FormShell>
  );
}

export function TransferDrawer({ feedLineId, banks }: { feedLineId: string; banks: Array<{ id: string; label: string }> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-7 items-center rounded-md border border-slate-300 px-2.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50">Transfer</button>
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="Record inter-bank transfer" subtitle="Move the statement line to another bank account with a balanced journal.">
        <FormShell action={recordBankTransferAction} onSuccess={() => setOpen(false)} className="space-y-3">
          <input type="hidden" name="fromFeedLineId" value={feedLineId} />
          <Field label="Destination bank account">
            <Select name="toBankAccountId" required defaultValue="">
              <option value="" disabled>Select bank…</option>
              {banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            </Select>
          </Field>
          <button type="submit" className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[12.5px] font-bold text-white">Record transfer</button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

export function NewBankRuleDrawer({ accounts, taxCodes }: { accounts: GlAccountOption[]; taxCodes: TaxCodeOption[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <TriggerButton label="New matching rule" onClick={() => setOpen(true)} />
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="New bank feed matching rule" subtitle="Rules auto-categorise recurring statement lines (e.g. bank charges → 6210)." width="2xl">
        <FormShell action={createBankFeedRuleAction} onSuccess={() => setOpen(false)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Rule name"><TextInput name="ruleName" required minLength={3} placeholder="NIP charges → 6210" /></Field>
          <Field label="Priority (lower runs first)"><TextInput name="priority" type="number" defaultValue="100" /></Field>
          <Field label="Match field">
            <Select name="matchField" defaultValue="DESCRIPTION">
              <option value="DESCRIPTION">Description</option><option value="REFERENCE">Reference</option><option value="ANY">Any</option>
            </Select>
          </Field>
          <Field label="Match mode">
            <Select name="matchMode" defaultValue="CONTAINS">
              {['CONTAINS', 'STARTS_WITH', 'EXACT', 'REGEX'].map((m) => <option key={m} value={m}>{m.replaceAll('_', ' ')}</option>)}
            </Select>
          </Field>
          <Field label="Pattern"><TextInput name="matchPattern" required minLength={2} placeholder="NIP CHARGE|SMS ALERT" /></Field>
          <Field label="Direction">
            <Select name="direction" defaultValue="">
              <option value="">Any direction</option><option value="INFLOW">Inflow</option><option value="OUTFLOW">Outflow</option>
            </Select>
          </Field>
          <Field label="Action">
            <Select name="actionType" defaultValue="CATEGORIZE">
              <option value="CATEGORIZE">Categorize to an account</option>
              <option value="TRANSFER">Record a transfer</option>
            </Select>
          </Field>
          <Field label="Target account"><AccountSelect accounts={accounts} name="targetAccountId" value="" /></Field>
          <Field label="Target division">
            <Select name="targetDivision" defaultValue="CORPORATE_HQ">
              <option value="CORPORATE_HQ">Corporate HQ</option><option value="AGRO_EXPORT">Agro Export</option><option value="POULTRY_FARM">Poultry Farm</option>
            </Select>
          </Field>
          <Field label="Default tax code">
            <Select name="taxCodeId" defaultValue=""><option value="">None</option>{taxCodes.map((t) => <option key={t.id} value={t.id}>{t.code} — {t.name}</option>)}</Select>
          </Field>
          <div className="sm:col-span-2">
            <button type="submit" className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[13px] font-bold text-white">Save rule</button>
          </div>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

// ---------------------------------------------------------------------------
//  6. RECONCILIATION
// ---------------------------------------------------------------------------

export function NewReconciliationDrawer({
  banks, transactions,
}: {
  banks: Array<{ id: string; label: string }>;
  transactions: Array<{ id: string; bankAccountId: string; label: string; amount: string; direction: string; date: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [bankId, setBankId] = useState('');
  const visible = transactions.filter((t) => t.bankAccountId === bankId);
  return (
    <>
      <TriggerButton label="New reconciliation" onClick={() => setOpen(true)} variant="dark" />
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="New bank reconciliation" subtitle="Enter the statement ending balance, tick every cleared transaction, then save the draft." width="2xl">
        <FormShell action={saveBankReconciliationAction} onSuccess={() => setOpen(false)} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Bank account">
              <Select name="bankAccountId" required value={bankId} onChange={(e) => setBankId(e.target.value)}>
                <option value="">Select bank…</option>
                {banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
              </Select>
            </Field>
            <Field label="Statement ending balance (₦)"><TextInput name="statementEndingBalance" type="number" step="0.01" required placeholder="From the bank statement" /></Field>
            <Field label="Statement start date"><TextInput name="statementStartDate" type="date" required defaultValue={today().slice(0, 8) + '01'} /></Field>
            <Field label="Statement end date"><TextInput name="statementEndDate" type="date" required defaultValue={today()} /></Field>
          </div>

          {bankId && (
            <div className="rounded-xl border border-slate-200">
              <div className="border-b border-slate-200 bg-[#F5F7F4] px-3 py-2 text-[11px] font-bold uppercase tracking-[0.08em] text-[#2C4418]">Tick cleared transactions ({visible.length})</div>
              <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto">
                {visible.length === 0 && <p className="px-3 py-4 text-[12px] text-slate-400">No unreconciled or cleared transactions for this bank account.</p>}
                {visible.map((t) => (
                  <label key={t.id} className="flex items-center gap-2.5 px-3 py-2 text-[12px] hover:bg-[#F9FBF8]">
                    <input type="checkbox" name="clearedTxId" value={t.id} className="h-4 w-4 rounded border-slate-300 text-[#0C8838]" />
                    <span className="tabular-nums text-slate-500">{t.date}</span>
                    <span className="flex-1 truncate text-slate-700">{t.label}</span>
                    <span className={`num tabular-nums font-semibold ${t.direction === 'INFLOW' ? 'text-cfo-green' : 'text-slate-700'}`}>{t.direction === 'INFLOW' ? '+' : '−'}₦{t.amount}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          <button type="submit" className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[13px] font-bold text-white">Save draft reconciliation</button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

export function CompleteReconciliationButton({ reconciliationId }: { reconciliationId: string }) {
  return (
    <FormShell action={completeBankReconciliationAction} className="inline">
      <input type="hidden" name="reconciliationId" value={reconciliationId} />
      <button type="submit" className="inline-flex h-7 items-center rounded-md bg-cfo-green px-2.5 text-[11px] font-bold text-white hover:bg-cfo-green/90">
        Complete &amp; lock
      </button>
    </FormShell>
  );
}

// ---------------------------------------------------------------------------
//  7. PAYABLES  &  8. RECEIVABLES  — shared bill / invoice drawer
// ---------------------------------------------------------------------------

export function NewVendorBillDrawer({
  suppliers, accounts, taxCodes,
}: {
  suppliers: PartyOption[]; accounts: GlAccountOption[]; taxCodes: TaxCodeOption[];
}) {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<LineDraft[]>([emptyLine()]);
  const update = (i: number, patch: Partial<LineDraft>) => setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const vatCodes = taxCodes.filter((t) => t.taxKind === 'VAT_INPUT' || t.taxKind === 'VAT_ZERO_RATED' || t.taxKind === 'VAT_EXEMPT');
  const whtCodes = taxCodes.filter((t) => t.taxKind === 'WHT_PAYABLE');

  return (
    <>
      <TriggerButton label="New vendor bill" onClick={() => setOpen(true)} variant="dark" />
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="New vendor bill" subtitle="A bill is drafted by the ACCOUNTANT and approved (posted) by the CFO or Director." width="2xl">
        <FormShell action={createVendorBillAction} onSuccess={() => setOpen(false)} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Vendor">
              <Select name="supplierId" required defaultValue="">
                <option value="" disabled>Select vendor…</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </Select>
            </Field>
            <Field label="Vendor invoice no."><TextInput name="vendorInvoiceNo" placeholder="The supplier's own reference" /></Field>
            <Field label="Bill date"><TextInput name="billDate" type="date" required defaultValue={today()} /></Field>
            <Field label="Due date"><TextInput name="dueDate" type="date" required defaultValue={today()} /></Field>
          </div>

          <div className="rounded-xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-200 bg-[#F5F7F4] px-3 py-2">
              <h3 className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#2C4418]">Bill lines</h3>
              <button type="button" onClick={() => setLines((p) => [...p, emptyLine()])} className="text-[11.5px] font-bold text-[#0C8838] hover:underline">+ Add line</button>
            </div>
            <div className="divide-y divide-slate-100">
              {lines.map((l, i) => (
                <div key={i} className="space-y-2 px-3 py-3">
                  <div className="grid grid-cols-12 gap-2">
                    <div className="col-span-12 sm:col-span-5"><AccountSelect accounts={accounts} value={l.glAccountId} onChange={(v) => update(i, { glAccountId: v })} allowControls={false} /></div>
                    <div className="col-span-6 sm:col-span-3"><TextInput name="description" placeholder="Line description" value={l.description} onChange={(e) => update(i, { description: e.target.value })} /></div>
                    <div className="col-span-3 sm:col-span-1"><TextInput name="qty" type="number" step="0.001" min="0.001" placeholder="Qty" value={l.qty} onChange={(e) => update(i, { qty: e.target.value })} /></div>
                    <div className="col-span-3 sm:col-span-3"><TextInput name="unitPrice" type="number" step="0.01" min="0" placeholder="Unit price ₦" value={l.unitPrice} onChange={(e) => update(i, { unitPrice: e.target.value })} /></div>
                  </div>
                  <div className="grid grid-cols-12 gap-2">
                    <div className="col-span-6 sm:col-span-4">
                      <Select name="lineDivision" value={l.division} onChange={(e) => update(i, { division: e.target.value })}>
                        <option value="CORPORATE_HQ">Corporate HQ</option><option value="AGRO_EXPORT">Agro Export</option><option value="POULTRY_FARM">Poultry Farm</option>
                      </Select>
                    </div>
                    <div className="col-span-6 sm:col-span-4">
                      <Select name="vatTaxCodeId" value={l.vatTaxCodeId} onChange={(e) => update(i, { vatTaxCodeId: e.target.value })}>
                        <option value="">No VAT</option>
                        {vatCodes.map((t) => <option key={t.id} value={t.id}>{t.code} · {t.ratePct}%</option>)}
                      </Select>
                    </div>
                    <div className="col-span-12 sm:col-span-4">
                      <Select name="whtTaxCodeId" value={l.whtTaxCodeId} onChange={(e) => update(i, { whtTaxCodeId: e.target.value })}>
                        <option value="">No WHT</option>
                        {whtCodes.map((t) => <option key={t.id} value={t.id}>{t.code} · {t.ratePct}%</option>)}
                      </Select>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <Field label="Notes"><TextArea name="notes" rows={2} placeholder="Internal note" /></Field>
          <button type="submit" className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[13px] font-bold text-white">Draft vendor bill</button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

export function NewInvoiceDrawer({
  customers, accounts, taxCodes,
}: {
  customers: PartyOption[]; accounts: GlAccountOption[]; taxCodes: TaxCodeOption[];
}) {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<LineDraft[]>([emptyLine()]);
  const update = (i: number, patch: Partial<LineDraft>) => setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const vatCodes = taxCodes.filter((t) => t.taxKind.startsWith('VAT'));
  const whtCodes = taxCodes.filter((t) => t.taxKind === 'WHT_RECEIVABLE' || t.taxKind === 'WHT_PAYABLE');

  return (
    <>
      <TriggerButton label="New invoice" onClick={() => setOpen(true)} variant="dark" />
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="New accounting invoice" subtitle="Revenue is recognised on approval; the invoice posts Dr Receivables / Cr Revenue + VAT." width="2xl">
        <FormShell action={createAccountingInvoiceAction} onSuccess={() => setOpen(false)} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Customer">
              <Select name="customerId" required defaultValue="">
                <option value="" disabled>Select customer…</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </Select>
            </Field>
            <Field label="Invoice date"><TextInput name="invoiceDate" type="date" required defaultValue={today()} /></Field>
            <Field label="Due date"><TextInput name="dueDate" type="date" required defaultValue={today()} /></Field>
          </div>

          <div className="rounded-xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-200 bg-[#F5F7F4] px-3 py-2">
              <h3 className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#2C4418]">Invoice lines</h3>
              <button type="button" onClick={() => setLines((p) => [...p, emptyLine()])} className="text-[11.5px] font-bold text-[#0C8838] hover:underline">+ Add line</button>
            </div>
            <div className="divide-y divide-slate-100">
              {lines.map((l, i) => (
                <div key={i} className="space-y-2 px-3 py-3">
                  <div className="grid grid-cols-12 gap-2">
                    <div className="col-span-12 sm:col-span-5"><AccountSelect accounts={accounts} value={l.glAccountId} onChange={(v) => update(i, { glAccountId: v })} allowControls={false} /></div>
                    <div className="col-span-6 sm:col-span-3"><TextInput name="description" placeholder="Line description" value={l.description} onChange={(e) => update(i, { description: e.target.value })} /></div>
                    <div className="col-span-3 sm:col-span-1"><TextInput name="qty" type="number" step="0.001" min="0.001" placeholder="Qty" value={l.qty} onChange={(e) => update(i, { qty: e.target.value })} /></div>
                    <div className="col-span-3 sm:col-span-3"><TextInput name="unitPrice" type="number" step="0.01" min="0" placeholder="Unit price ₦" value={l.unitPrice} onChange={(e) => update(i, { unitPrice: e.target.value })} /></div>
                  </div>
                  <div className="grid grid-cols-12 gap-2">
                    <div className="col-span-6 sm:col-span-4">
                      <Select name="lineDivision" value={l.division} onChange={(e) => update(i, { division: e.target.value })}>
                        <option value="CORPORATE_HQ">Corporate HQ</option><option value="AGRO_EXPORT">Agro Export</option><option value="POULTRY_FARM">Poultry Farm</option>
                      </Select>
                    </div>
                    <div className="col-span-6 sm:col-span-4">
                      <Select name="vatTaxCodeId" value={l.vatTaxCodeId} onChange={(e) => update(i, { vatTaxCodeId: e.target.value })}>
                        <option value="">No VAT</option>
                        {vatCodes.map((t) => <option key={t.id} value={t.id}>{t.code} · {t.ratePct}%</option>)}
                      </Select>
                    </div>
                    <div className="col-span-12 sm:col-span-4">
                      <Select name="whtTaxCodeId" value={l.whtTaxCodeId} onChange={(e) => update(i, { whtTaxCodeId: e.target.value })}>
                        <option value="">No WHT</option>
                        {whtCodes.map((t) => <option key={t.id} value={t.id}>{t.code} · {t.ratePct}%</option>)}
                      </Select>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <Field label="Notes"><TextArea name="notes" rows={2} placeholder="Terms / delivery note" /></Field>
          <button type="submit" className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[13px] font-bold text-white">Draft invoice</button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

export function ApproveVendorBillForm({ vendorBillId }: { vendorBillId: string }) {
  return (
    <FormShell action={approveVendorBillAction} className="inline">
      <input type="hidden" name="vendorBillId" value={vendorBillId} />
      <button type="submit" className="inline-flex h-7 items-center rounded-md bg-cfo-green px-2.5 text-[11px] font-bold text-white hover:bg-cfo-green/90">Approve</button>
    </FormShell>
  );
}

export function ApproveInvoiceForm({ accountingInvoiceId }: { accountingInvoiceId: string }) {
  return (
    <FormShell action={approveAccountingInvoiceAction} className="inline">
      <input type="hidden" name="accountingInvoiceId" value={accountingInvoiceId} />
      <button type="submit" className="inline-flex h-7 items-center rounded-md bg-cfo-green px-2.5 text-[11px] font-bold text-white hover:bg-cfo-green/90">Approve</button>
    </FormShell>
  );
}

export function PayBillsDrawer({
  supplierId, supplierLabel, bills, banks,
}: {
  supplierId: string; supplierLabel: string;
  bills: Array<{ id: string; billRef: string; outstanding: string }>;
  banks: Array<{ id: string; label: string }>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-7 items-center rounded-md bg-[#111C09] px-2.5 text-[11px] font-bold text-white hover:bg-[#1E3110]">
        Pay bills
      </button>
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title={`Release payment — ${supplierLabel}`} subtitle="CFO / DIRECTOR only. Each bill is row-locked (SELECT … FOR UPDATE) so two payments cannot overpay it." width="2xl">
        <FormShell action={payVendorBillsAction} onSuccess={() => setOpen(false)} className="space-y-3">
          <input type="hidden" name="supplierId" value={supplierId} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Payment date"><TextInput name="paymentDate" type="date" required defaultValue={today()} /></Field>
            <Field label="Bank account">
              <Select name="bankAccountId" defaultValue="">
                <option value="">No bank (journal only)</option>
                {banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
              </Select>
            </Field>
            <Field label="Reference"><TextInput name="reference" placeholder="Transfer ref" /></Field>
          </div>
          <div className="rounded-xl border border-slate-200">
            <div className="border-b border-slate-200 bg-[#F5F7F4] px-3 py-2 text-[11px] font-bold uppercase tracking-[0.08em] text-[#2C4418]">Allocate to bills</div>
            <div className="divide-y divide-slate-100">
              {bills.map((b) => (
                <div key={b.id} className="flex items-center gap-3 px-3 py-2 text-[12px]">
                  <input type="hidden" name="billId" value={b.id} />
                  <span className="w-32 font-mono text-[11.5px] font-semibold text-[#2C4418]">{b.billRef}</span>
                  <span className="flex-1 text-slate-500">Outstanding <span className="num tabular-nums font-semibold text-slate-700">₦{b.outstanding}</span></span>
                  <TextInput name="billAmount" type="number" step="0.01" min="0" defaultValue={b.outstanding} className="w-40 text-right" />
                </div>
              ))}
            </div>
          </div>
          <button type="submit" className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[12.5px] font-bold text-white">Release payment</button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

export function RecordReceiptDrawer({
  accountingInvoiceId, invoiceRef, outstanding, banks,
}: {
  accountingInvoiceId: string; invoiceRef: string; outstanding: string;
  banks: Array<{ id: string; label: string }>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-7 items-center rounded-md bg-[#111C09] px-2.5 text-[11px] font-bold text-white hover:bg-[#1E3110]">Record receipt</button>
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title={`Record receipt — ${invoiceRef}`} subtitle="Debits the bank and clears the receivable.">
        <FormShell action={recordInvoiceReceiptAction} onSuccess={() => setOpen(false)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <input type="hidden" name="accountingInvoiceId" value={accountingInvoiceId} />
          <Field label="Amount received (₦)"><TextInput name="amount" type="number" step="0.01" min="0.01" required defaultValue={outstanding} /></Field>
          <Field label="Received date"><TextInput name="receivedDate" type="date" required defaultValue={today()} /></Field>
          <Field label="Bank account">
            <Select name="bankAccountId" defaultValue="">
              <option value="">None</option>
              {banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            </Select>
          </Field>
          <Field label="Bank reference"><TextInput name="reference" placeholder="Teller / transfer ref" /></Field>
          <div className="sm:col-span-2">
            <button type="submit" className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[12.5px] font-bold text-white">Record receipt</button>
          </div>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

export function VendorCreditNoteDrawer({ vendorBillId, billRef }: { vendorBillId: string; billRef: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-7 items-center rounded-md border border-slate-300 px-2.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50">Credit note</button>
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title={`Vendor credit note — ${billRef}`} subtitle="CFO / DIRECTOR only. Reduces the payable and posts the contra.">
        <FormShell action={createVendorCreditNoteAction} onSuccess={() => setOpen(false)} className="space-y-3">
          <input type="hidden" name="vendorBillId" value={vendorBillId} />
          <Field label="Credit amount (₦)"><TextInput name="amount" type="number" step="0.01" min="0.01" required /></Field>
          <Field label="Credit date"><TextInput name="creditDate" type="date" required defaultValue={today()} /></Field>
          <Field label="Reason"><TextArea name="reason" required minLength={4} rows={2} placeholder="e.g. Short delivery — 20 bags rejected" /></Field>
          <button type="submit" className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[12.5px] font-bold text-white">Issue credit note</button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

export function CustomerCreditNoteDrawer({ accountingInvoiceId, invoiceRef }: { accountingInvoiceId: string; invoiceRef: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-7 items-center rounded-md border border-slate-300 px-2.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50">Credit note</button>
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title={`Customer credit note — ${invoiceRef}`} subtitle="CFO / DIRECTOR only. Reduces the receivable and the revenue.">
        <FormShell action={createCustomerCreditNoteAction} onSuccess={() => setOpen(false)} className="space-y-3">
          <input type="hidden" name="accountingInvoiceId" value={accountingInvoiceId} />
          <Field label="Credit amount (₦)"><TextInput name="amount" type="number" step="0.01" min="0.01" required /></Field>
          <Field label="Credit date"><TextInput name="creditDate" type="date" required defaultValue={today()} /></Field>
          <Field label="Reason"><TextArea name="reason" required minLength={4} rows={2} placeholder="e.g. Quality claim — 5 MT rejected" /></Field>
          <button type="submit" className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[12.5px] font-bold text-white">Issue credit note</button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

// ---------------------------------------------------------------------------
//  9. BUDGETS
// ---------------------------------------------------------------------------

export function NewBudgetDrawer({
  accounts, periods,
}: {
  accounts: GlAccountOption[];
  periods: Array<{ id: string; periodCode: string; name: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Array<{ glAccountId: string; fiscalPeriodId: string; budgetAmountNgn: string; division: string }>>([
    { glAccountId: '', fiscalPeriodId: periods[0]?.id ?? '', budgetAmountNgn: '', division: 'CORPORATE_HQ' },
  ]);
  const update = (i: number, patch: Partial<typeof rows[number]>) => setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  return (
    <>
      <TriggerButton label="New budget" onClick={() => setOpen(true)} variant="dark" />
      <SlideOverDrawer open={open} onClose={() => setOpen(false)} title="New budget" subtitle="Per-account, per-period budget lines — P&L budget-vs-actual reads them." width="2xl">
        <FormShell action={createBudgetAction} onSuccess={() => setOpen(false)} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Budget name"><TextInput name="name" required minLength={3} placeholder="FY2027 operating budget" /></Field>
            <Field label="Fiscal year"><TextInput name="fiscalYear" type="number" required defaultValue={new Date().getUTCFullYear()} /></Field>
            <Field label="Division scope (optional)">
              <Select name="divisionScope" defaultValue="">
                <option value="">All divisions</option><option value="AGRO_EXPORT">Agro Export</option><option value="POULTRY_FARM">Poultry Farm</option><option value="CORPORATE_HQ">Corporate HQ</option>
              </Select>
            </Field>
          </div>
          <div className="rounded-xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-200 bg-[#F5F7F4] px-3 py-2">
              <h3 className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#2C4418]">Budget lines</h3>
              <button type="button" onClick={() => setRows((p) => [...p, { glAccountId: '', fiscalPeriodId: periods[0]?.id ?? '', budgetAmountNgn: '', division: 'CORPORATE_HQ' }])} className="text-[11.5px] font-bold text-[#0C8838] hover:underline">+ Add line</button>
            </div>
            <div className="divide-y divide-slate-100">
              {rows.map((r, i) => (
                <div key={i} className="grid grid-cols-12 gap-2 px-3 py-2.5">
                  <div className="col-span-12 sm:col-span-5"><AccountSelect accounts={accounts} value={r.glAccountId} onChange={(v) => update(i, { glAccountId: v })} /></div>
                  <div className="col-span-6 sm:col-span-3">
                    <Select name="fiscalPeriodId" value={r.fiscalPeriodId} onChange={(e) => update(i, { fiscalPeriodId: e.target.value })}>
                      {periods.map((p) => <option key={p.id} value={p.id}>{p.periodCode}</option>)}
                    </Select>
                  </div>
                  <div className="col-span-6 sm:col-span-2"><TextInput name="budgetAmountNgn" type="number" step="0.01" min="0" placeholder="₦" value={r.budgetAmountNgn} onChange={(e) => update(i, { budgetAmountNgn: e.target.value })} /></div>
                  <div className="col-span-12 sm:col-span-2">
                    <Select name="lineDivision" value={r.division} onChange={(e) => update(i, { division: e.target.value })}>
                      <option value="CORPORATE_HQ">Corp HQ</option><option value="AGRO_EXPORT">Agro Export</option><option value="POULTRY_FARM">Poultry Farm</option>
                    </Select>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <button type="submit" className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-[#111C09] px-4 text-[13px] font-bold text-white">Draft budget</button>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}

export function ApproveBudgetForm({ budgetHeaderId }: { budgetHeaderId: string }) {
  return (
    <FormShell action={approveBudgetAction} className="inline">
      <input type="hidden" name="budgetHeaderId" value={budgetHeaderId} />
      <button type="submit" className="inline-flex h-7 items-center rounded-md bg-cfo-green px-2.5 text-[11px] font-bold text-white hover:bg-cfo-green/90">Approve</button>
    </FormShell>
  );
}

// Re-export for pages that only need the type.
export type { AccountingActionState };
