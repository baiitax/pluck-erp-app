import { BsFileEarmarkPdfFill } from 'react-icons/bs';

/**
 * Opens a generated PDF in a new tab.
 *
 * A plain <a> on purpose: the target is an API route that streams
 * `application/pdf`, so Next's client-side router must not intercept it. The
 * server enforces the permission (`po.read`), so the link is safe to render for
 * any role that can already read the record.
 */
export default function PdfLink({
  href,
  label,
  caption,
}: {
  href: string;
  label: string;
  /** Optional visible caption (e.g. "Full 4-doc dossier"). */
  caption?: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={label}
      aria-label={label}
      className={
        caption
          ? 'inline-flex items-center gap-1.5 rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11px] font-bold text-cfo-ink transition-colors duration-150 hover:border-[#2C4418]/40 hover:bg-[#EFF3ED] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30'
          : 'grid h-7 w-7 place-items-center rounded-lg text-slate-400 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30'
      }
    >
      <BsFileEarmarkPdfFill size={caption ? 12 : 13} aria-hidden />
      {caption && <span>{caption}</span>}
    </a>
  );
}
