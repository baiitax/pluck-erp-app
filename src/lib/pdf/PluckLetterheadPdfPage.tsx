import PluckLetterheadPage, {
  PluckPdfMark,
  pdfTable,
  pdfType,
  type LetterheadPageProps,
} from '@/lib/pdf/PluckLetterheadPage';

/**
 * ============================================================================
 *  PLUCK LETTERHEAD PDF PAGE — the react-pdf half of the brand system
 *  ---------------------------------------------------------------------------
 *  This module is the documented entry point every PDF endpoint imports. It is
 *  a thin, named facade over `PluckLetterheadPage` (the vector A4 frame) rather
 *  than a second implementation:
 *
 *    • one frame in the codebase — `PluckLetterheadPage` — so a change to the
 *      header band, the watermark or the footer ribbon cannot be applied to
 *      one PDF and missed by another;
 *    • `PluckLetterheadWebSheet` is the web/print twin of this frame, built to
 *      the same geometry (header 0…108 pt, footer 742…841.89 pt, padding
 *      124 / 112 / 48 / 48). The two are the same design in two media.
 *
 *  New PDF documents should import from here; existing ones importing
 *  `PluckLetterheadPage` keep working unchanged.
 * ============================================================================
 */

/** The A4 letterhead page — see `PluckLetterheadPage` for the frame geometry. */
export default function PluckLetterheadPdfPage(props: LetterheadPageProps) {
  return <PluckLetterheadPage {...props} />;
}

/** The traced crest as a react-pdf <Svg>, optionally in the watermark tint. */
export const PluckLetterheadPdfMark = PluckPdfMark;

/** Shared table style sheet for PDF ledgers and schedules. */
export const pluckPdfTable = pdfTable;

/** Shared type style sheet (section titles, eyebrows, labels, values). */
export const pluckPdfType = pdfType;

export type { LetterheadPageProps };
export type PluckLetterheadPdfPageProps = LetterheadPageProps;
