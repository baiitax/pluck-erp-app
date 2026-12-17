'use client';

import { useState } from 'react';
import { BsPlusCircle } from 'react-icons/bs';

import FormShell from '@/components/forms/FormShell';
import SlideOverDrawer, { DrawerFooter, DrawerSection } from '@/components/ui/SlideOverDrawer';
import { FieldShell } from '@/components/ui/FormPrimitives';
import { createBankAccountAction } from '@/actions/crud';

const input = 'h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30';

/** Open a bank account. Balances start empty; closings are captured weekly. */
export default function CreateBankAccountDrawer() {
  const [open, setOpen] = useState(false);
  const [currency, setCurrency] = useState<'NGN' | 'USD'>('NGN');

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#111C09] px-3.5 text-[12.5px] font-semibold text-white shadow-xs transition-colors duration-150 hover:bg-[#1E3110]"
      >
        <BsPlusCircle size={13} aria-hidden /> Add bank account
      </button>

      <SlideOverDrawer
        open={open}
        onClose={() => setOpen(false)}
        title="Add a bank account"
        subtitle="Every payment, receipt and settlement must post against an account in its own currency."
        footer={<DrawerFooter form="create-bank-form" onCancel={() => setOpen(false)} submitLabel="Create account" />}
      >
        <FormShell id="create-bank-form" action={createBankAccountAction} onSuccess={() => setOpen(false)}>
          <DrawerSection step={1} title="Account identity">
            <FieldShell label="Bank name" htmlFor="bank-name">
              <input id="bank-name" name="bankName" required className={input} />
            </FieldShell>
            <FieldShell label="Account name" htmlFor="bank-account-name">
              <input id="bank-account-name" name="accountName" required className={input} />
            </FieldShell>
            <FieldShell label="Account number" htmlFor="bank-account-number">
              <input id="bank-account-number" name="accountNumber" required className={`${input} num`} />
            </FieldShell>
            <div>
              <span className="block text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-500">Currency</span>
              <input type="hidden" name="currency" value={currency} />
              <div className="mt-1 grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1">
                {(['NGN', 'USD'] as const).map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setCurrency(code)}
                    aria-pressed={currency === code}
                    className={`rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition-colors duration-150 ${currency === code ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-800'}`}
                  >
                    {code}
                  </button>
                ))}
              </div>
            </div>
          </DrawerSection>

          <DrawerSection step={2} title="Routing (optional)">
            <FieldShell label="SWIFT / BIC" htmlFor="bank-swift">
              <input id="bank-swift" name="swiftCode" className={`${input} num`} />
            </FieldShell>
            <FieldShell label="Sort code" htmlFor="bank-sort">
              <input id="bank-sort" name="sortCode" className={`${input} num`} />
            </FieldShell>
            <FieldShell label="Intermediary bank" htmlFor="bank-intermediary">
              <input id="bank-intermediary" name="intermediaryBank" className={input} />
            </FieldShell>
            <FieldShell label="Notes" htmlFor="bank-notes">
              <textarea id="bank-notes" name="notes" rows={2} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30" />
            </FieldShell>
          </DrawerSection>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}
