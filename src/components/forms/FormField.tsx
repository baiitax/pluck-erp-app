import type { ReactNode } from 'react';

const inputCls = 'h-9 w-full rounded-lg border border-cfo-line bg-white px-2.5 text-[12px] text-cfo-ink placeholder:text-cfo-muted/60';

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-cfo-muted">{label}</span>
      {children}
      {hint && <span className="mt-0.5 block text-[10px] text-cfo-muted">{hint}</span>}
    </label>
  );
}

export function TextInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${inputCls} ${props.className ?? ''}`} />;
}
export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`${inputCls} ${props.className ?? ''}`} />;
}
export function TextArea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`min-h-[64px] w-full rounded-lg border border-cfo-line bg-white px-2.5 py-2 text-[12px] text-cfo-ink ${props.className ?? ''}`} />;
}
