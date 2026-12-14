import Link from 'next/link';
import { BsArrowLeft } from 'react-icons/bs';

import PrintButton from '@/components/ui/PrintButton';

/** Document toolbar shown above A4 sheets; removed by @media print. */
export default function PrintToolbar({ backHref, backLabel, title }: { backHref: string; backLabel: string; title: string }) {
  return (
    <div className="no-print mb-4 flex items-center justify-between gap-3">
      <Link href={backHref} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-cfo-line bg-white px-3 text-[12px] font-semibold text-cfo-ink">
        <BsArrowLeft size={13} aria-hidden /> {backLabel}
      </Link>
      <span className="hidden text-[12px] font-semibold text-cfo-muted sm:block">{title}</span>
      <PrintButton label="Print / Save PDF" />
    </div>
  );
}
