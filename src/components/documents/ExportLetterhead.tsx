import type { ReactNode } from 'react';

import { EXPORT_CONTACT_EMAIL } from '@/lib/documents/export-sheet';
import { FONT_STACK } from '@/lib/typography';

/**
 * The export letterhead: green swoosh top and bottom, logo, footer with the
 * contact address and QR. One instance wraps all four customer-facing export
 * documents so their branding cannot diverge.
 *
 * Self-contained: the logo is served from /public/brand, the QR is an inline
 * SVG-free image generated at request time by the caller and passed in. Print
 * rules sit in a single <style> block so the sheet prints identically from the
 * dashboard and from a saved snapshot.
 *
 * Print fidelity notes:
 *   • @page margin 0 — the swoosh art bleeds to the page edge; the inner
 *     padding restores the text margin.
 *   • print-color-adjust: exact — without it browsers drop the dark green bands.
 */
const LETTERHEAD_CSS = `
  .xl-sheet {
    /* Brand palette — identical to src/lib/brand.ts and the PDF letterhead. */
    --xl-green: #2C4418;
    --xl-green-mid: #0C8838;
    --xl-green-bright: #00BC60;
    --xl-grey: #DDE3DA;
    --xl-light: #F0F8F4;
    --xl-body: #111827;
    --xl-muted: #4B5563;
    position: relative;
    width: 100%;
    max-width: 820px;
    margin: 0 auto;
    background: #fff;
    color: var(--xl-body);
    font-family: ${FONT_STACK.sans};
    font-size: 10.5pt;
    line-height: 1.5;
    padding: 0 0 56px;
    /* A4 proportion, so the foot of the page (swoosh, contact line, QR) is
       always at the bottom of the paper and never rides up under the
       signature block on a short document. */
    min-height: 1119px;
    overflow: hidden;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .xl-art { display: block; width: 100%; }
  .xl-art-top { position: absolute; top: 0; left: 0; right: 0; }
  .xl-art-bottom { position: absolute; bottom: 0; left: 0; right: 0; }
  .xl-content { position: relative; z-index: 2; padding: 184px 56px 0; }
  .xl-logo { position: absolute; top: 30px; right: 52px; z-index: 3; width: 132px; }
  .xl-bgmark {
    position: absolute; top: 360px; left: 50%; transform: translateX(-50%);
    width: 420px; opacity: .05; z-index: 0; pointer-events: none;
  }
  .xl-heading { font-size: 15pt; font-weight: 700; text-align: right; letter-spacing: .01em; margin: 0; }
  .xl-ref { text-align: right; font-size: 10pt; margin: 2px 0 0; }
  .xl-subject { font-size: 11pt; font-weight: 700; text-transform: uppercase; margin: 0 0 18px; }
  .xl-paragraph { margin: 0 0 12px; }
  .xl-sign { margin-top: 28px; }
  .xl-sign-for { font-size: 9.5pt; font-weight: 700; text-transform: uppercase; margin: 0 0 27px; }
  .xl-sign-rule { border-top: 1px solid #6B7280; width: 232px; margin: 0 0 3px; }
  .xl-sign-name { font-size: 10pt; font-weight: 700; margin: 0; }
  .xl-sign-role { font-size: 9.5pt; margin: 0; }
  .xl-footer {
    position: absolute; bottom: 20px; left: 0; right: 0; z-index: 3;
    text-align: center; font-size: 9pt; letter-spacing: .14em; color: #E8F3E2; margin: 0;
  }
  .xl-qr { position: absolute; bottom: 12px; right: 40px; z-index: 4; width: 58px; height: 58px; background: #fff; padding: 3px; }
  .xl-muted { color: var(--xl-muted); }
  .xl-sheet .num, .xl-sheet .tabular, .xl-sheet .pluck-mono { font-family: ${FONT_STACK.mono}; font-variant-numeric: tabular-nums lining-nums; }
  @media print {
    @page { size: A4; margin: 0; }
    /* The document toolbar (Print / Share) is screen chrome. The generic
       DocumentShell hides it in its own print rules, which these sheets do
       not include, so it is hidden here too. */
    .doc-no-print { display: none !important; }
    /* Height is fixed a hair under the page and min-height cleared, or the
       screen rule (1119px) outranks it and spills a blank second sheet. */
    .xl-sheet { max-width: none; box-shadow: none; min-height: 0; height: 296mm; overflow: hidden; }
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
`;

/**
 * Decorative swoosh art, drawn inline so it prints regardless of network.
 * Top: dark band flowing left-to-right with a silver shadow and a bright
 * accent curve. Bottom: mirrored band.
 */
function TopSwoosh() {
  return (
    <svg className="xl-art xl-art-top" viewBox="0 0 820 150" preserveAspectRatio="none" aria-hidden focusable="false">
      <path d="M0 0 L820 0 L820 44 C700 96 520 110 340 72 C200 42 80 28 0 58 Z" fill="#2C4418" />
      <path d="M0 58 C90 30 210 44 350 74 C520 112 700 98 820 46 L820 62 C700 114 520 128 350 88 C210 58 90 46 0 74 Z" fill="#DDE3DA" />
      <path d="M0 74 C110 52 230 66 360 92 C530 126 700 112 820 62 L820 70 C700 120 530 134 360 100 C230 74 110 62 0 82 Z" fill="#00BC60" />
    </svg>
  );
}

function BottomSwoosh() {
  return (
    <svg className="xl-art xl-art-bottom" viewBox="0 0 820 120" preserveAspectRatio="none" aria-hidden focusable="false">
      <path d="M820 120 L820 66 C690 24 520 14 350 52 C210 82 90 96 0 66 L0 120 Z" fill="#2C4418" />
      <path d="M820 66 C690 24 520 14 350 52 C210 82 90 96 0 66 L0 52 C90 82 210 68 350 38 C520 0 690 10 820 52 Z" fill="#DDE3DA" />
      <path d="M820 52 C690 10 520 0 350 38 C210 68 90 82 0 52 L0 44 C90 74 210 60 350 30 C520 -8 690 2 820 44 Z" fill="#00BC60" />
    </svg>
  );
}

export default function ExportLetterhead({
  children,
  qrDataUrl,
}: {
  children: ReactNode;
  /** A data: URL for the contact QR. Omitted when QR generation is unavailable. */
  qrDataUrl?: string;
}) {
  return (
    <article className="xl-sheet">
      <style>{LETTERHEAD_CSS}</style>
      <TopSwoosh />
      <BottomSwoosh />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="xl-logo" src="/brand/pluck-agro-logo.jpg" alt="Pluck Agro" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="xl-bgmark" src="/brand/pluck-agro-symbol.jpg" alt="" aria-hidden />
      <div className="xl-content">{children}</div>
      <p className="xl-footer">contact us at: {EXPORT_CONTACT_EMAIL}</p>
      {qrDataUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="xl-qr" src={qrDataUrl} alt="" aria-hidden />
      )}
    </article>
  );
}
