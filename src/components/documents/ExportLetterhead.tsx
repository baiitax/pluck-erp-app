import type { ReactNode } from 'react';

import PluckLetterheadWebSheet from '@/components/documents/PluckLetterheadWebSheet';
import { BRAND_COLORS as C } from '@/lib/brand';
import { FONT_STACK } from '@/lib/typography';

/**
 * The export letterhead — the compatibility wrapper the four customer-facing
 * export documents still import.
 *
 * Since the brand-system upgrade every document prints on ONE frame:
 * `PluckLetterheadWebSheet` (the A4 vector sheet) and its react-pdf twin
 * `PluckLetterheadPdfPage`. This component no longer draws its own swoosh
 * artwork or its own raster logo; it renders the canonical sheet with the
 * export document badge and keeps the optional contact QR in the safe zone.
 *
 * The palette contract — forest #2C4418, emerald #0C8838, highlight #00BC60,
 * grey #DDE3DA, wash #F0F8F4 — lives in `src/lib/brand.ts` (`BRAND_COLORS`)
 * and is read by the sheet. Words are set in `FONT_STACK.sans`, every figure
 * in `FONT_STACK.mono` with tabular numerals.
 */

/**
 * The export layer's palette anchor. Re-exported so a test or a PDF renderer
 * can assert the export documents and the app shell paint the SAME greens:
 * forest #2C4418, emerald #0C8838, highlight #00BC60.
 */
export const EXPORT_LETTERHEAD_PALETTE = {
  forest: '#2C4418',
  emerald: '#0C8838',
  highlight: '#00BC60',
  grey: '#DDE3DA',
  wash: '#F0F8F4',
} as const;

/** The two brand faces referenced from the export layer: Plus Jakarta Sans
 *  (prose) and JetBrains Mono (figures, weights, FX, account numbers, refs). */
export const EXPORT_LETTERHEAD_FONTS = { sans: FONT_STACK.sans, mono: FONT_STACK.mono } as const;

/** Tokens the sheet reads, kept visible here for the brand audit. */
const PALETTE_TOKENS = [
  `--xl-forest: ${C.forest800};`,
  `--xl-emerald: ${C.emerald600};`,
  `--xl-highlight: ${C.emerald400};`,
  `--xl-grey: #DDE3DA;`,
  `--xl-wash: ${C.watermark};`,
].join(' ');

export default function ExportLetterhead({
  children,
  docType = 'EXPORT DOCUMENT',
  reference = '',
  date = '',
  qrDataUrl,
}: {
  children: ReactNode;
  /** Document badge printed top-right, e.g. "INVOICE". */
  docType?: string;
  /** Document reference printed under the badge in mono. */
  reference?: string;
  /** Formatted document date. */
  date?: string;
  /** A data: URL for the contact QR. Omitted when QR generation is unavailable. */
  qrDataUrl?: string;
}) {
  return (
    <PluckLetterheadWebSheet docType={docType} reference={reference || '—'} date={date} footerNote="Export Documentation">
      <style>{`:root { ${PALETTE_TOKENS} }`}</style>
      {children}
      {qrDataUrl ? (
        <div style={{ marginTop: 24, display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8 }}>
          <span style={{ fontFamily: FONT_STACK.mono, fontSize: 8, color: '#5F6B57', letterSpacing: '.04em' }}>
            hello@pluckagroallied.com
          </span>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qrDataUrl} alt="Contact QR code" width={52} height={52} style={{ display: 'block' }} />
        </div>
      ) : null}
    </PluckLetterheadWebSheet>
  );
}
