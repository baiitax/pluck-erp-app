'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { BsCheckCircle, BsExclamationCircle, BsPencilSquare, BsThreeDotsVertical } from 'react-icons/bs';

import FormShell from '@/components/forms/FormShell';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import SlideOverDrawer, { DrawerFooter, DrawerSection } from '@/components/ui/SlideOverDrawer';
import { setRecordActiveAction, updateRecordAction } from '@/actions/crud';
import { CRUD_SPECS, editableFields, type CrudEntity, type FieldSpec } from '@/lib/crud/spec';

const input = 'h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30';

function Control({ field, value }: { field: FieldSpec; value: string }) {
  if (field.kind === 'textarea') {
    return (
      <textarea
        id={`crud-${field.name}`}
        name={field.name}
        rows={3}
        defaultValue={value}
        required={field.required}
        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
      />
    );
  }
  if (field.kind === 'select') {
    return (
      <select id={`crud-${field.name}`} name={field.name} defaultValue={value} required={field.required} className={input}>
        {!field.required && <option value="">—</option>}
        {(field.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    );
  }
  return (
    <input
      id={`crud-${field.name}`}
      name={field.name}
      type={field.kind === 'date' ? 'date' : field.kind === 'number' ? 'number' : 'text'}
      defaultValue={value}
      required={field.required}
      step={field.step}
      min={field.min}
      className={`${input} ${field.kind === 'date' || field.kind === 'number' ? 'num' : ''}`}
    />
  );
}

/**
 * Row-level actions for every operational ledger: edit the fields the record's
 * status still allows, and retire it the way that ledger permits (deactivate,
 * cancel, or not at all — posted documents must be reversed).
 *
 * The drawer renders from `CRUD_SPECS`, so a field that is locked in this status
 * is not shown at all, and the server refuses it even if it is submitted.
 */
export default function RecordActions({
  entity,
  id,
  reference,
  status,
  values,
  active = true,
}: {
  entity: CrudEntity;
  id: string;
  reference: string;
  status: string;
  values: Record<string, string>;
  active?: boolean;
}) {
  const spec = CRUD_SPECS[entity];
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ ok?: boolean; error?: string } | null>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);

  const fields = editableFields(entity, status);
  const retirement = spec.retirement;
  const canRetire =
    retirement.kind === 'flag' ||
    (retirement.kind === 'status' && retirement.from.includes(status));

  const retireLabel =
    retirement.kind === 'flag'
      ? active ? retirement.label : retirement.reactivateLabel
      : retirement.kind === 'status'
        ? retirement.label
        : 'Retire';

  const retireReason =
    retirement.kind === 'none'
      ? retirement.reason
      : retirement.kind === 'status' && !canRetire
        ? `Only ${retirement.from.join(', ')} records can be cancelled — this one is ${status}.`
        : undefined;

  function runRetire() {
    const direction = retirement.kind === 'flag' && !active ? 'reactivate' : 'deactivate';
    const fd = new FormData();
    fd.set('entity', entity);
    fd.set('id', id);
    fd.set('direction', direction);
    start(async () => {
      const state = await setRecordActiveAction({}, fd);
      setResult(state);
      setConfirming(false);
      setOpen(false);
    });
  }

  return (
    <div className="relative flex items-center justify-end gap-1" ref={menu}>
      {result?.error && (
        <span role="alert" className="flex items-center gap-1 text-[10px] font-semibold text-rose-600">
          <BsExclamationCircle size={11} aria-hidden /> {result.error}
        </span>
      )}
      {result?.ok && (
        <span className="flex items-center gap-1 text-[10px] font-semibold text-emerald-600">
          <BsCheckCircle size={11} aria-hidden /> saved
        </span>
      )}

      <button
        type="button"
        aria-label={`Actions for ${reference}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
      >
        <BsThreeDotsVertical size={13} />
      </button>

      {open && (
        <div role="menu" className="absolute right-0 top-8 z-40 w-56 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
          <button
            type="button"
            role="menuitem"
            disabled={fields.length === 0}
            onClick={() => { setOpen(false); setEditing(true); }}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-400"
          >
            <BsPencilSquare size={12} aria-hidden /> Edit {spec.label.toLowerCase()}
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canRetire}
            title={retireReason}
            onClick={() => { setOpen(false); setConfirming(true); }}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] font-medium text-rose-600 transition-colors duration-150 hover:bg-rose-50 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-transparent"
          >
            <BsExclamationCircle size={12} aria-hidden /> {retireLabel}
          </button>
          {retireReason && <p className="px-3 pb-2 pt-1 text-[10.5px] leading-4 text-slate-400">{retireReason}</p>}
        </div>
      )}

      <SlideOverDrawer
        open={editing}
        onClose={() => setEditing(false)}
        title={`Edit ${spec.label.toLowerCase()}`}
        subtitle={`${reference} · status ${status}. Fields that have posted are hidden — the ledger will not let them change.`}
        reference={reference}
        footer={<DrawerFooter form="crud-update-form" onCancel={() => setEditing(false)} submitLabel="Save changes" hint="Every change is written to the audit trail." />}
      >
        <FormShell id="crud-update-form" action={updateRecordAction} onSuccess={() => setEditing(false)} onResult={setResult}>
          <input type="hidden" name="entity" value={entity} />
          <input type="hidden" name="id" value={id} />
          <DrawerSection step={1} title="Editable now" description={`${fields.length} field(s) are still open on this record.`}>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {fields.map((field) => (
                <div key={field.name} className={field.kind === 'textarea' ? 'sm:col-span-2' : ''}>
                  <label htmlFor={`crud-${field.name}`} className="block text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                    {field.label}{field.required && <span className="text-rose-500"> *</span>}
                  </label>
                  <div className="mt-1">
                    <Control field={field} value={values[field.name] ?? ''} />
                  </div>
                  {field.hint && <p className="mt-1 text-[10.5px] text-slate-400">{field.hint}</p>}
                </div>
              ))}
            </div>
          </DrawerSection>
        </FormShell>
      </SlideOverDrawer>

      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={runRetire}
        pending={pending}
        tone="danger"
        title={`${retireLabel}: ${reference}?`}
        description={
          retirement.kind === 'none'
            ? retirement.reason
            : retirement.kind === 'flag'
              ? 'The record and its history stay in the database; it simply stops appearing in pickers and cannot be posted against.'
              : 'The document is cancelled. Nothing is deleted and the audit trail keeps the decision.'
        }
        confirmLabel={retireLabel}
        cancelLabel="Back"
      >
        {retirement.kind === 'status' && (
          <p>Status changes from <b>{status}</b> to <b>{retirement.value}</b>.</p>
        )}
      </ConfirmDialog>
    </div>
  );
}
