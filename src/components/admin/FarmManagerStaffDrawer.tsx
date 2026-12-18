'use client';

import { useState } from 'react';
import { BsPersonPlus } from 'react-icons/bs';

import SlideOverDrawer from '@/components/ui/SlideOverDrawer';
import { Field, Select, TextInput } from '@/components/forms/FormField';
import { createUserAction } from '@/actions/admin';

type ActionState = { error?: string; ok?: boolean; message?: string };

/**
 * "+ Appoint / Edit Farm Manager" drawer. Kept client-side so the farm-profile
 * fields reveal only when the chosen role is FARM_MANAGER, then submit to
 * `createUserAction` which creates the `User` + `FarmManager` rows atomically.
 */
export default function FarmManagerStaffDrawer({ sites }: { sites: Array<{ id: string; siteCode: string; name: string }> }) {
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<string>('FARM_MANAGER');
  const [assigned, setAssigned] = useState<string[]>([]);
  const [state, setState] = useState<ActionState>({});

  const isFarm = role === 'FARM_MANAGER';
  const toggle = (id: string) => setAssigned((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id]));

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="flex items-center gap-1.5 rounded-lg bg-[#0C8838] px-3 py-2 text-[12px] font-bold text-white hover:bg-[#0A6B2C]">
        <BsPersonPlus size={13} aria-hidden /> Appoint / Edit Farm Manager
      </button>
      <SlideOverDrawer
        open={open}
        onClose={() => setOpen(false)}
        title="Appoint / Edit Farm Manager"
        subtitle="Creates the User account and the farm profile in a single transaction. When the role is FARM_MANAGER the manager is scoped to their assigned sites unless granted all-site visibility."
        width="2xl"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-cfo-line px-3 py-2 text-[12px] font-semibold text-cfo-ink">Cancel</button>
            <button type="submit" form="farm-manager-form" className="rounded-lg bg-[#0C8838] px-3 py-2 text-[12px] font-bold text-white hover:bg-[#0A6B2C]">Create account</button>
          </div>
        }
      >
        <form
          id="farm-manager-form"
          action={async (fd: FormData) => { const res = await createUserAction({}, fd); setState(res); if (res.ok) { setOpen(false); setAssigned([]); } }}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
        >
          {state.error && <p className="col-span-full rounded-lg bg-rose-50 px-3 py-2 text-[12px] font-semibold text-rose-700">{state.error}</p>}
          <Field label="Staff code"><TextInput name="staffCode" required placeholder="PLK-FM-001" /></Field>
          <Field label="Full name"><TextInput name="fullName" required /></Field>
          <Field label="Email"><TextInput name="email" type="email" required /></Field>
          <Field label="Phone"><TextInput name="phone" /></Field>
          <Field label="Role">
            <Select name="role" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="DIRECTOR">Director</option>
              <option value="CFO">Chief Financial Officer</option>
              <option value="ACCOUNTANT">Accountant</option>
              <option value="HOD">Head of Department</option>
              <option value="OPERATIONS_STAFF">Operations Staff</option>
              <option value="FARM_MANAGER">Farm Manager</option>
            </Select>
          </Field>
          <Field label="Initial password" hint="Minimum 8 characters"><TextInput name="password" type="password" minLength={8} required /></Field>

          <div className={isFarm ? 'col-span-full mt-1 border-t border-cfo-line pt-3' : 'hidden'}>
            <h4 className="text-[11px] font-bold uppercase tracking-wide text-[#5F6B57]">Farm Manager profile</h4>
          </div>
          <div className={isFarm ? 'contents' : 'hidden'}>
              <Field label="Primary farm site" hint={sites.length === 0 ? 'No active farm site exists yet.' : undefined}>
                <Select name="primaryFarmSiteId" required={isFarm} defaultValue="" disabled={sites.length === 0}>
                  <option value="" disabled>Select site…</option>
                  {sites.map((s) => <option key={s.id} value={s.id}>{s.siteCode} — {s.name}</option>)}
                </Select>
              </Field>
              <Field label="Specialization"><TextInput name="specialization" placeholder="e.g. Layer production, broiler nutrition" /></Field>
              <Field label="Vet / licence no."><TextInput name="licenseOrVetRegNo" placeholder="Optional" /></Field>
              <Field label="Daily expense request limit (₦)" hint="Expenses above this are flagged for CFO approval"><TextInput name="dailyExpenseRequestLimitNgn" type="number" min={0} step="0.01" defaultValue="250000.00" /></Field>
              <Field label="Mortality alert threshold (%)" hint="Abnormal mortality triggers above this % of opening birds"><TextInput name="mortalityAlertThresholdPct" type="number" min={0} step="0.01" defaultValue="0.50" /></Field>
              <div className="sm:col-span-2">
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-cfo-muted">Additional assigned sites</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {sites.map((s) => (
                    <label key={s.id} className="flex items-center gap-1.5 rounded-lg border border-cfo-line px-2 py-1.5 text-[11.5px]">
                      <input type="checkbox" checked={assigned.includes(s.id)} onChange={() => toggle(s.id)} className="h-3.5 w-3.5" />
                      <span><span className="font-mono text-[10.5px] font-semibold">{s.siteCode}</span> — {s.name}</span>
                    </label>
                  ))}
                </div>
              </div>
              <input type="hidden" name="assignedSiteIds" value={JSON.stringify(assigned)} />
          </div>
        </form>
      </SlideOverDrawer>
    </>
  );
}
