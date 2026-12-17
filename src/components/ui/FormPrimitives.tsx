'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BsChevronDown, BsSearch } from 'react-icons/bs';

const FIELD =
  'h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-[12.5px] text-slate-900 outline-none transition placeholder:text-slate-400 focus-visible:border-[#0C8838] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30 disabled:bg-slate-50 disabled:text-slate-400';

const LABEL = 'block text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-500';

const thousands = (raw: string, decimals = 2) => {
  const clean = raw.replace(/[^\d.-]/g, '');
  if (clean === '') return '';
  const [whole, fraction] = clean.split('.');
  const grouped = (whole ?? '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction === undefined ? grouped : `${grouped}.${fraction.slice(0, decimals)}`;
};

export function FieldShell({
  label, htmlFor, hint, error, children, className = '',
}: {
  label: string; htmlFor?: string; hint?: string; error?: string; children: React.ReactNode; className?: string;
}) {
  return (
    <div className={className}>
      <label className={LABEL} htmlFor={htmlFor}>{label}</label>
      <div className="mt-1">{children}</div>
      {error ? (
        <p className="mt-1 text-[11px] font-medium text-rose-600" role="alert">{error}</p>
      ) : hint ? (
        <p className="mt-1 text-[11px] text-slate-500">{hint}</p>
      ) : null}
    </div>
  );
}

/**
 * Money input. Keeps the literal `name`/`id` the server action expects, shows a
 * currency badge and live thousands grouping while the raw numeric value is
 * what gets submitted.
 */
export function CurrencyInput({
  name, id, label, currency = 'NGN', defaultValue = '', hint, error, placeholder, required, disabled, decimals = 2,
}: {
  name: string; id?: string; label: string; currency?: 'NGN' | 'USD';
  defaultValue?: string | number; hint?: string; error?: string; placeholder?: string;
  required?: boolean; disabled?: boolean; decimals?: number;
}) {
  const fieldId = id ?? name;
  const [value, setValue] = useState(String(defaultValue ?? ''));
  const symbol = currency === 'USD' ? '$' : '₦';
  const shown = thousands(value, decimals);
  // The visible field is cosmetic (thousands grouping); the submitted value is
  // the raw number, because the server action validates a numeric string.
  const raw = value.replace(/[^\d.-]/g, '');

  return (
    <FieldShell label={label} htmlFor={fieldId} hint={hint} error={error}>
      <div className="relative">
        <input type="hidden" name={name} value={raw} />
        <span className="pointer-events-none absolute left-0 top-0 grid h-9 w-8 place-items-center rounded-l-lg border-r border-slate-200 bg-slate-50 text-[12px] font-semibold text-slate-500">
          {symbol}
        </span>
        <input
          id={fieldId}
          inputMode="decimal"
          autoComplete="off"
          required={required}
          disabled={disabled}
          placeholder={placeholder}
          value={shown}
          onChange={(event) => setValue(event.target.value)}
          aria-invalid={error ? true : undefined}
          className={`${FIELD} num pl-10 text-right ${error ? 'border-rose-300 focus-visible:border-rose-500 focus-visible:ring-rose-500/25' : ''}`}
        />
        {currency === 'USD' && (
          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-semibold uppercase tracking-wide text-slate-400">USD</span>
        )}
      </div>
    </FieldShell>
  );
}

/** Weight input with a KG/MT unit pill and a live bag-equivalent hint. */
export function WeightInput({
  name, id, label, unit = 'KG', bagKg = 100, defaultValue = '', hint, error, required, disabled,
}: {
  name: string; id?: string; label: string; unit?: 'KG' | 'MT'; bagKg?: number;
  defaultValue?: string | number; hint?: string; error?: string; required?: boolean; disabled?: boolean;
}) {
  const fieldId = id ?? name;
  const [value, setValue] = useState(String(defaultValue ?? ''));
  const kg = Number(value.replace(/,/g, '')) * (unit === 'MT' ? 1000 : 1);
  const bags = Number.isFinite(kg) && kg > 0 && bagKg > 0 ? kg / bagKg : 0;

  return (
    <FieldShell label={label} htmlFor={fieldId} hint={hint} error={error}>
      <div className="relative">
        <input type="hidden" name={name} value={value.replace(/[^\d.-]/g, '')} />
        <input
          id={fieldId}
          inputMode="decimal"
          autoComplete="off"
          required={required}
          disabled={disabled}
          value={thousands(value, 3)}
          onChange={(event) => setValue(event.target.value)}
          aria-invalid={error ? true : undefined}
          className={`${FIELD} num pr-12 text-right ${error ? 'border-rose-300 focus-visible:border-rose-500 focus-visible:ring-rose-500/25' : ''}`}
        />
        <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-slate-600">
          {unit}
        </span>
      </div>
      {bags > 0 && (
        <p className="num mt-1 text-right text-[10.5px] text-slate-400">≈ {bags.toLocaleString('en-GB', { maximumFractionDigits: 2 })} bags @ {bagKg} kg</p>
      )}
    </FieldShell>
  );
}

export interface SelectOption { value: string; label: string; hint?: string }

/**
 * Keyboard-filterable combobox for the long lists (suppliers, customers,
 * products, banks) where a native `<select>` with 50+ rows is unusable.
 *
 * Submits through a hidden input carrying the original `name`, so server
 * actions and tests that read the form value are unaffected.
 */
export function SearchableSelect({
  name, id, label, options, defaultValue = '', placeholder = 'Select…', hint, error, required, disabled, onValueChange,
}: {
  name: string; id?: string; label: string; options: SelectOption[];
  defaultValue?: string; placeholder?: string; hint?: string; error?: string;
  required?: boolean; disabled?: boolean;
  /** Lets a parent drive a live calculation from the chosen value. */
  onValueChange?: (value: string) => void;
}) {
  const fieldId = id ?? name;
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [value, setValue] = useState(defaultValue);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  const selected = options.find((option) => option.value === value);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === '') return options;
    return options.filter((option) => `${option.label} ${option.hint ?? ''}`.toLowerCase().includes(q));
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);

  function choose(option: SelectOption) {
    setValue(option.value);
    setQuery('');
    setOpen(false);
    onValueChange?.(option.value);
  }

  return (
    <FieldShell label={label} htmlFor={fieldId} hint={hint} error={error}>
      <div className="relative" ref={box}>
        <input type="hidden" name={name} value={value} required={required} />
        <button
          type="button"
          id={fieldId}
          disabled={disabled}
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={listId}
          className={`${FIELD} flex items-center justify-between gap-2 text-left ${error ? 'border-rose-300' : ''}`}
        >
          <span className={`truncate ${selected ? 'text-slate-900' : 'text-slate-400'}`}>
            {selected ? selected.label : placeholder}
          </span>
          <BsChevronDown size={11} className={`shrink-0 text-slate-400 transition-transform duration-150 ${open ? 'rotate-180' : ''}`} aria-hidden />
        </button>

        {open && (
          <div className="absolute z-50 mt-1 w-full overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="relative border-b border-slate-100">
              <BsSearch className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" size={11} aria-hidden />
              <input
                autoFocus
                value={query}
                onChange={(event) => { setQuery(event.target.value); setActive(0); }}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') { event.preventDefault(); setActive((i) => Math.min(i + 1, filtered.length - 1)); }
                  if (event.key === 'ArrowUp') { event.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
                  if (event.key === 'Enter') { event.preventDefault(); const pick = filtered[active]; if (pick) choose(pick); }
                  if (event.key === 'Escape') { event.preventDefault(); setOpen(false); }
                }}
                placeholder="Type to filter…"
                aria-label={`Filter ${label}`}
                className="h-9 w-full bg-white pl-7 pr-2 text-[12.5px] outline-none"
              />
            </div>
            <ul id={listId} role="listbox" className="cfo-scrollbar max-h-56 overflow-y-auto py-1">
              {filtered.length === 0 && <li className="px-3 py-2 text-[12px] text-slate-400">No match</li>}
              {filtered.map((option, index) => (
                <li key={option.value} role="option" aria-selected={option.value === value}>
                  <button
                    type="button"
                    onClick={() => choose(option)}
                    onMouseEnter={() => setActive(index)}
                    className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[12.5px] transition-colors duration-100 ${index === active ? 'bg-[#0C8838]/10 text-[#0A6B2C]' : 'text-slate-700 hover:bg-slate-50'}`}
                  >
                    <span className="truncate">{option.label}</span>
                    {option.hint && <span className="num shrink-0 text-[10.5px] text-slate-400">{option.hint}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </FieldShell>
  );
}

/** Recessed live-calculation well for form totals. */
export function TotalWell({
  rows, total,
}: {
  rows: Array<{ label: string; value: string; negative?: boolean }>;
  total: { label: string; value: string };
}) {
  return (
    <div className="well px-3 py-2.5">
      <dl className="space-y-1">
        {rows.map((row) => (
          <div key={row.label} className="flex items-baseline justify-between gap-2 text-[11.5px]">
            <dt className="text-slate-500">{row.label}</dt>
            <dd className={`num font-medium ${row.negative ? 'text-rose-600' : 'text-slate-700'}`}>{row.value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-2 flex items-baseline justify-between gap-2 border-t border-slate-200 pt-2">
        <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">{total.label}</dt>
        <dd className="num text-[14px] font-semibold text-slate-900">{total.value}</dd>
      </div>
    </div>
  );
}
