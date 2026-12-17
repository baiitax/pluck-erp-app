'use client';

import { useState } from 'react';
import { BsPlusCircle } from 'react-icons/bs';

import FormShell from '@/components/forms/FormShell';
import SlideOverDrawer, { DrawerFooter, DrawerSection } from '@/components/ui/SlideOverDrawer';
import { FieldShell, SearchableSelect } from '@/components/ui/FormPrimitives';

type ActionState = { error?: string; ok?: boolean; message?: string };

const naira = (n: number) =>
  `₦${Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const ENTRY_TYPES = [
  { value: 'DISBURSEMENT', label: 'Disbursement', help: 'Cash leaves the bank; the prepaid asset grows.' },
  { value: 'REFUND', label: 'Refund', help: 'Cash returns from the agent; the prepaid asset shrinks.' },
  { value: 'ADJUSTMENT', label: 'Adjustment', help: 'Corrects either direction after reconciliation.' },
] as const;

/**
 * Record an advance, refund or adjustment against a buying agent.
 *
 * The three entry types are a segmented control rather than a `<select>`,
 * because the sign rule differs per type and the operator should see which way
 * the asset will move before typing the amount.
 *
 * Submitted names are unchanged: `supplierId`, `entryType`, `amountNgn`,
 * `transactionDate`, `productId`, `bankAccountId`, `description`.
 */
export default function SupplierAdvanceDrawer({
  action, suppliers, products, banks, today,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  suppliers: Array<{ id: string; name: string }>;
  products: Array<{ id: string; legacyCode: string; name: string }>;
  banks: Array<{ id: string; bankName: string; accountNumber: string }>;
  today: string;
}) {
  const [open, setOpen] = useState(false);
  const [entryType, setEntryType] = useState<string>('DISBURSEMENT');
  const [amount, setAmount] = useState('');

  const amountValue = Number(amount.replace(/[^\d.-]/g, ''));
  const magnitude = Number.isFinite(amountValue) ? Math.abs(amountValue) : 0;
  const increases = entryType === 'DISBURSEMENT' ? true : entryType === 'REFUND' ? false : amountValue >= 0;
  const active = ENTRY_TYPES.find((t) => t.value === entryType) ?? ENTRY_TYPES[0];

  function reset() {
    setEntryType('DISBURSEMENT');
    setAmount('');
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#111C09] px-3.5 text-[12.5px] font-semibold text-white shadow-xs transition-colors duration-150 hover:bg-[#1E3110] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30 focus-visible:ring-offset-1"
      >
        <BsPlusCircle size={13} aria-hidden /> Record advance
      </button>

      <SlideOverDrawer
        open={open}
        onClose={() => setOpen(false)}
        title="Record advance / refund"
        subtitle="Prepaid inventory asset against a buying agent. Sign direction follows the entry type."
        reference="ADV- · issued on save"
        footer={<DrawerFooter form="supplier-advance-form" onCancel={() => setOpen(false)} submitLabel="Record entry" hint="Adjustments need a supporting description." />}
      >
        <FormShell
          id="supplier-advance-form"
          action={action}
          onSuccess={() => { setOpen(false); reset(); }}
        >
          <DrawerSection step={1} title="Counterparty & date">
            <SearchableSelect
              name="supplierId"
              label="Buying agent / supplier"
              required
              placeholder="Select supplier…"
              options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
            />
            <div>
              <span className="block text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-500">Entry type</span>
              <input type="hidden" name="entryType" value={entryType} />
              <div className="mt-1 grid grid-cols-3 gap-1.5 rounded-xl bg-slate-100 p-1">
                {ENTRY_TYPES.map((type) => (
                  <button
                    key={type.value}
                    type="button"
                    onClick={() => setEntryType(type.value)}
                    aria-pressed={entryType === type.value}
                    className={`rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition-colors duration-150 ${entryType === type.value ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-800'}`}
                  >
                    {type.label}
                  </button>
                ))}
              </div>
              <p className="mt-1 text-[11px] text-slate-500">{active.help}</p>
            </div>
            <FieldShell label="Transaction date" htmlFor="advance-date">
              <input
                id="advance-date"
                name="transactionDate"
                type="date"
                required
                defaultValue={today}
                className="num h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
              />
            </FieldShell>
          </DrawerSection>

          <DrawerSection step={2} title="Amount & source" description="Enter the amount as a positive figure — a refund is stored against the asset automatically.">
            <FieldShell
              label="Amount (NGN)"
              htmlFor="advance-amount"
              hint={entryType === 'REFUND' ? 'Stored as an outflow from the prepaid asset.' : 'Stored as entered.'}
            >
              <div className="relative">
                <input type="hidden" name="amountNgn" value={amount.replace(/[^\d.-]/g, '')} />
                <span className="pointer-events-none absolute left-0 top-0 grid h-9 w-8 place-items-center rounded-l-lg border-r border-slate-200 bg-slate-50 text-[12px] font-semibold text-slate-500">₦</span>
                <input
                  id="advance-amount"
                  inputMode="decimal"
                  required
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="num h-9 w-full rounded-lg border border-slate-200 bg-white pl-10 pr-3 text-right text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
                />
              </div>
            </FieldShell>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <SearchableSelect
                name="bankAccountId"
                label="Bank account (optional)"
                placeholder="— none —"
                options={[{ value: '', label: '— none —' }, ...banks.map((b) => ({ value: b.id, label: b.bankName, hint: b.accountNumber }))]}
              />
              <SearchableSelect
                name="productId"
                label="Product (optional)"
                placeholder="— none —"
                options={[{ value: '', label: '— none —' }, ...products.map((p) => ({ value: p.id, label: `${p.legacyCode} — ${p.name}`, hint: p.name }))]}
              />
            </div>
          </DrawerSection>

          <DrawerSection step={3} title="Live asset movement">
            <div className="well px-3 py-3">
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                {entryType === 'DISBURSEMENT' ? 'Prepaid asset increases' : entryType === 'REFUND' ? 'Prepaid asset decreases' : 'Adjustment'}
              </p>
              <p className={`num mt-1 text-[20px] font-semibold ${increases ? 'text-emerald-700' : 'text-rose-600'}`}>
                {magnitude > 0 ? `${increases ? '+' : '−'}${naira(magnitude)}` : '—'}
              </p>
              <p className="mt-1.5 text-[11px] leading-4 text-slate-500">
                {entryType === 'DISBURSEMENT'
                  ? 'Increases the supplier advance asset and reduces the bank balance by the same amount.'
                  : entryType === 'REFUND'
                    ? 'Reduces the advance asset and increases the bank balance — the agent has returned cash.'
                    : 'Moves the advance asset in the direction you entered, after a signed reconciliation.'}
              </p>
            </div>
          </DrawerSection>

          <DrawerSection title="Description">
            <FieldShell label="What this cash was for" htmlFor="advance-description">
              <textarea
                id="advance-description"
                name="description"
                rows={2}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
              />
            </FieldShell>
          </DrawerSection>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}
