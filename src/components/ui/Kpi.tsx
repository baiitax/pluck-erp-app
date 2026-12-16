import type { ReactNode } from 'react';

import KpiStatCard, { type KpiTone } from '@/components/ui/KpiStatCard';

/**
 * Back-compatible alias of `KpiStatCard`.
 *
 * Every existing call site (`<Kpi label value sub icon tone />`, 20+ pages)
 * inherits the new tier-1 card, mono figure and medallion without being edited;
 * new call sites should use `KpiStatCard` directly to pass `delta`, `source`
 * and `exact`.
 */
export default function Kpi({
  label, value, sub, icon, tone = 'slate', delta, source, exact,
}: {
  label: string; value: string; sub?: string; icon?: ReactNode;
  tone?: KpiTone | 'green' | 'blue' | 'orange' | 'red' | 'slate';
  delta?: string; source?: string; exact?: string;
}) {
  return <KpiStatCard label={label} value={value} sub={sub} icon={icon} tone={tone} delta={delta} source={source} exact={exact} />;
}
