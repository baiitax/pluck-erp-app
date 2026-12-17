import Link from 'next/link';
import { BsFileEarmarkPdf } from 'react-icons/bs';

/**
 * Row-level link to a record's shareable document.
 *
 * Kept separate from RecordActions on purpose: opening a document is a read and
 * must stay available to read-only roles, while the actions menu is write-gated.
 */
export default function DocLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      title={label}
      aria-label={label}
      className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
    >
      <BsFileEarmarkPdf size={13} aria-hidden />
    </Link>
  );
}
