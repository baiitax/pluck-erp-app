import type { ReactNode } from 'react';

const TONESTYLES: Record<string, string> = {
  green: 'bg-cfo-green-soft text-cfo-green',
  blue: 'bg-cfo-blue-soft text-cfo-blue',
  orange: 'bg-cfo-orange-soft text-cfo-orange',
  red: 'bg-cfo-red-soft text-cfo-red',
  slate: 'bg-cfo-surface-2 text-cfo-muted',
};

export default function Kpi({
  label, value, sub, icon, tone = 'slate',
}: {
  label: string; value: string; sub?: string; icon?: ReactNode;
  tone?: 'green' | 'blue' | 'orange' | 'red' | 'slate';
}) {
  return (
    <article className="cfo-card cfo-card-pad">
      <div className="flex items-start justify-between gap-3">
        <p className="cfo-kpi-label">{label}</p>
        {icon && <span className={`grid h-7 w-7 place-items-center rounded-lg ${TONESTYLES[tone]}`}>{icon}</span>}
      </div>
      <p className="cfo-kpi-value mt-2">{value}</p>
      {sub && <p className="mt-1 text-[11px] leading-snug text-cfo-muted">{sub}</p>}
    </article>
  );
}
