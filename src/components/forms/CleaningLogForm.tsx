'use client';

import { useState } from 'react';
import Decimal from 'decimal.js';
import { BsCheckCircle, BsExclamationTriangle, BsPlusCircle } from 'react-icons/bs';

import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';

const WASTE_FIELDS = [
  { name: 'redGumKg', label: 'Red Gum' },
  { name: 'dangerKg', label: 'Danger' },
  { name: 'stoneGumKg', label: 'Stone Gum' },
  { name: 'tsakiKg', label: 'Tsaki' },
  { name: 'dustKg', label: 'Dust' },
  { name: 'grade3Kg', label: 'Grade 3' },
  { name: 'powderKg', label: 'Powder' },
  { name: 'grade2SpecialKg', label: 'Grade 2 Special' },
] as const;

/**
 * Daily cleaning capture with live client-side mass balance:
 *   clean + Σ by-products  <=  raw used   (hard block)
 *   visible gap = raw − (clean + waste)   (advisory: unseen loss / moisture)
 */
export default function CleaningLogForm({
  action,
  products,
}: {
  action: (prev: { error?: string; ok?: boolean; message?: string }, fd: FormData) => Promise<{ error?: string; ok?: boolean; message?: string }>;
  products: Array<{ id: string; legacyCode: string; name: string }>;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [state, setState] = useState<{ error?: string; ok?: boolean; message?: string }>({});
  const [values, setValues] = useState<Record<string, string>>({ rawUsedKg: '', cleanOutputKg: '' });
  const [pending, setPending] = useState(false);

  const decimal = (v: string | undefined) => /^\d+(?:\.\d+)?$/.test(v ?? '') ? new Decimal(v!) : new Decimal(0);
  const raw = decimal(values.rawUsedKg);
  const clean = decimal(values.cleanOutputKg);
  const waste = WASTE_FIELDS.reduce((sum, field) => sum.plus(decimal(values[field.name])), new Decimal(0));
  const gap = raw.minus(clean).minus(waste);
  const yieldPct = raw.gt(0) ? clean.div(raw).times(100) : new Decimal(0);
  const overAllocated = gap.lt(0);
  const hasGap = gap.gt(0);
  const validInputs = Object.values(values).every(v => v === '' || /^\d{1,12}(?:\.\d{1,3})?$/.test(v));
  const canSubmit = raw.gt(0) && !overAllocated && validInputs;

  const set = (k: string, v: string) => setValues((prev) => ({ ...prev, [k]: v }));

  async function onSubmit(fd: FormData) {
    if (!canSubmit) return;
    setPending(true);
    const res = await action({}, fd);
    setPending(false);
    setState(res);
    if (res.ok) setValues({ rawUsedKg: '', cleanOutputKg: '' });
  }

  return (
    <form action={onSubmit} className="space-y-4">
      {state.error && <p className="rounded-lg bg-cfo-red-soft px-3 py-2 text-[12px] font-semibold text-cfo-red">{state.error}</p>}
      {state.ok && state.message && <p className="flex items-center gap-1.5 rounded-lg bg-cfo-green-soft px-3 py-2 text-[12px] font-semibold text-cfo-green"><BsCheckCircle size={13} aria-hidden /> {state.message}</p>}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Product">
          <Select name="productId" required defaultValue="">
            <option value="" disabled>Select product…</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}
          </Select>
        </Field>
        <Field label="Production date"><TextInput name="productionDate" type="date" defaultValue={today} required /></Field>
        <Field label="Raw used (kg)" hint="Fed into the cleaning line">
          <TextInput name="rawUsedKg" type="number" step="0.001" min="0.001" required value={values.rawUsedKg ?? ''} onChange={(e) => set('rawUsedKg', e.target.value)} />
        </Field>
        <Field label="Clean output (kg)" hint="Grade-I / II / II-Special finished">
          <TextInput name="cleanOutputKg" type="number" step="0.001" min="0" required value={values.cleanOutputKg ?? ''} onChange={(e) => set('cleanOutputKg', e.target.value)} />
        </Field>
      </div>

      {/* Live mass-balance validator */}
      <div className={`rounded-xl border px-4 py-3 ${raw.lte(0) ? 'border-cfo-line bg-cfo-surface-2' : overAllocated ? 'border-cfo-red/40 bg-cfo-red-soft' : hasGap ? 'border-cfo-orange/40 bg-cfo-orange-soft' : 'border-cfo-green/30 bg-cfo-green-soft'}`}>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-[12px]">
          <span>Raw <b className="tabular">{raw.toFixed(3)} kg</b></span>
          <span>Clean <b className="tabular">{clean.toFixed(3)} kg</b> <span className="text-cfo-muted">({yieldPct.toFixed(2)}% yield)</span></span>
          <span>By-products <b className="tabular">{waste.toFixed(3)} kg</b></span>
          <span>
            {overAllocated
              ? <><BsExclamationTriangle size={12} className="inline text-cfo-red" aria-hidden /> <b className="text-cfo-red">Over-allocated by {gap.abs().toFixed(3)} kg — clean + waste exceeds raw input.</b></>
              : hasGap
                ? <><BsExclamationTriangle size={12} className="inline text-cfo-orange" aria-hidden /> <b className="text-cfo-orange">{gap.toFixed(3)} kg unaccounted</b> <span className="text-cfo-muted">(automatically recorded as unseen loss)</span></>
                : <><BsCheckCircle size={12} className="inline text-cfo-green" aria-hidden /> <b className="text-cfo-green">Mass balance closes.</b></>}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {WASTE_FIELDS.map((f) => (
          <Field key={f.name} label={f.label}>
            <TextInput name={f.name} type="number" step="0.001" min="0" placeholder="0" value={values[f.name] ?? ''} onChange={(e) => set(f.name, e.target.value)} />
          </Field>
        ))}
      </div>

      <Field label="Notes"><TextArea name="notes" placeholder="Moisture, abnormal losses, supervisor remarks" /></Field>

      <SubmitButton disabled={!canSubmit || pending}><BsPlusCircle size={13} aria-hidden /> Submit Cleaning Log</SubmitButton>
      {!canSubmit && raw.gt(0) && <p className="text-[11px] text-cfo-red">Fix the mass balance before submitting: clean output may not exceed raw input.</p>}
    </form>
  );
}
