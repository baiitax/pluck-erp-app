import type { CSSProperties, ReactNode } from 'react';

import PluckAgroCrestLogo from '@/components/brand/PluckAgroCrestLogo';
import {
  BRAND_COLORS as C,
  BRAND_CONTACT_EMAIL,
  BRAND_HUBS,
  LEGAL_ENTITY_NAME,
  LETTERHEAD_METRICS as M,
} from '@/lib/brand';
import { FONT_STACK } from '@/lib/typography';

/**
 * ============================================================================
 *  PLUCK LETTERHEAD — the web / print sheet
 *  ---------------------------------------------------------------------------
 *  One stationery frame for every printable page, preview drawer and shared
 *  document: an A4 sheet (`794 × 1123 px` at 96 DPI) with
 *
 *    • a 144 px header band — forest field, emerald sweep, the inline vector
 *      crest, the legal entity name, both hubs and the document badge;
 *    • a centred crest WATERMARK between 39 % and 63 % of the page height
 *      (y 438…708 of 1123), painted in the stationery wash, never a raster;
 *    • an angled footer ribbon occupying 87.2 %–100 % of the page height
 *      (y 979…1123), carrying the contact line and the page counter;
 *    • a safe content zone padded 124 / 112 / 48 / 48 px, so body copy never
 *      prints under the header band or the footer ribbon.
 *
 *  The geometry mirrors `src/lib/pdf/PluckLetterheadPdfPage.tsx` (A4 points:
 *  header 0…108, footer 742…841.89, padding 124/112/48/48). The two are the
 *  same design in two media: a printed HTML sheet and a react-pdf page.
 *
 *  Print rules: `@page { size: A4; margin: 0 }`, `print-color-adjust: exact`
 *  so the dark bands survive, and the sheet's fixed 794 px width is released
 *  so the browser paginates a long document rather than clipping it.
 *
 *  Self-contained: only inline SVG, inline <style> and live text in the two
 *  brand faces (Plus Jakarta Sans / JetBrains Mono). Nothing here fetches.
 * ============================================================================
 */

/** A4 at 96 DPI — 210 mm × 297 mm. */
const A4_PX = { width: 794, height: 1123 } as const;
/** Header band height (px). Mirrors the PDF 108 pt header scaled to 96 DPI. */
const HEADER_PX = 144;
/** Footer ribbon starts at 87.2 % of the page height. */
const FOOTER_TOP_PCT = 87.2;

const SHEET_CSS = `
  .plh-sheet {
    position: relative;
    width: var(--plh-w, ${A4_PX.width}px);
    min-height: var(--plh-h, ${A4_PX.height}px);
    margin: 0 auto;
    background: #FFFFFF;
    color: #111827;
    font-family: ${FONT_STACK.sans};
    font-size: 11px;
    line-height: 1.45;
    overflow: hidden;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  /* ---- header band: 0 … 144 px ------------------------------------------ */
  .plh-header { position: absolute; top: 0; left: 0; right: 0; height: ${HEADER_PX}px; z-index: 3; }
  .plh-header-art { position: absolute; inset: 0; width: 100%; height: ${HEADER_PX}px; display: block; }
  .plh-header-row {
    position: absolute; inset: 0;
    display: flex; align-items: flex-start; justify-content: space-between;
    padding: 22px ${M.paddingRight}px 0 ${M.paddingLeft}px;
  }
  .plh-brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .plh-brand-name {
    margin: 0; font-size: 12px; font-weight: 700; letter-spacing: .09em;
    color: #FFFFFF; line-height: 1.15;
  }
  .plh-brand-hub { margin: 2px 0 0; font-size: 7.4px; color: #CFE3C8; letter-spacing: .03em; }
  .plh-badge { text-align: right; max-width: 260px; }
  .plh-badge-type {
    margin: 0; font-size: 12.5px; font-weight: 700; letter-spacing: .08em;
    color: #FFFFFF; text-transform: uppercase; line-height: 1.15;
  }
  .plh-badge-ref {
    margin: 3px 0 0; font-family: ${FONT_STACK.mono}; font-variant-numeric: tabular-nums lining-nums;
    font-size: 8.4px; color: #DCEBD4;
  }
  .plh-badge-date { margin: 1px 0 0; font-family: ${FONT_STACK.mono}; font-size: 8.4px; color: #DCEBD4; }

  /* ---- crest watermark: 39 % … 63 % of the page height ------------------- */
  .plh-watermark {
    position: absolute; left: 50%; top: 39%; transform: translateX(-50%);
    width: 300px; z-index: 0; pointer-events: none; user-select: none;
  }
  .plh-watermark svg { width: 100%; height: auto; }

  /* ---- footer ribbon: 87.2 % … 100 % ------------------------------------ */
  .plh-footer { position: absolute; left: 0; right: 0; bottom: 0; height: ${(100 - FOOTER_TOP_PCT).toFixed(1)}%; z-index: 3; }
  .plh-footer-art { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .plh-footer-row {
    position: absolute; left: ${M.paddingLeft}px; right: ${M.paddingRight}px; bottom: 24px;
    display: flex; align-items: flex-end; justify-content: space-between; gap: 16px;
  }
  .plh-footer-text { margin: 0; font-size: 7.4px; color: #E8F3E2; letter-spacing: .02em; }
  .plh-footer-meta {
    margin: 0; font-family: ${FONT_STACK.mono}; font-variant-numeric: tabular-nums lining-nums;
    font-size: 7.4px; color: #E8F3E2; text-align: right; white-space: nowrap;
  }

  /* ---- safe content zone: 124 / 112 / 48 / 48 --------------------------- */
  .plh-body {
    position: relative; z-index: 2;
    padding: ${M.paddingTop}px ${M.paddingRight}px ${M.paddingBottom}px ${M.paddingLeft}px;
  }

  /* ---- diagonal status watermark (DRAFT / VOID / CERTIFIED) ------------- */
  .plh-diagonal {
    position: absolute; left: 50%; top: 50%; z-index: 1;
    transform: translate(-50%, -50%) rotate(-28deg);
    width: 140%; text-align: center; pointer-events: none; user-select: none;
    font-weight: 800; letter-spacing: .08em; line-height: 1.25;
    font-size: 40px; color: rgba(17,28,9,.05);
  }
  .plh-diagonal strong { display: block; }

  /* ---- type helpers shared by every document body ----------------------- */
  .plh-sheet .num, .plh-sheet .tabular, .plh-sheet .pluck-mono {
    font-family: ${FONT_STACK.mono}; font-variant-numeric: tabular-nums lining-nums;
  }
  .plh-sheet table { border-collapse: collapse; width: 100%; }
  .plh-sheet h1, .plh-sheet h2, .plh-sheet h3 { margin: 0; }

  @media print {
    @page { size: A4 var(--plh-page, portrait); margin: 0; }
    .plh-sheet { width: auto; min-height: 0; box-shadow: none; margin: 0; overflow: visible; }
    .plh-body { padding-top: ${M.paddingTop}px; padding-bottom: ${M.paddingBottom}px; }
    .doc-no-print, .no-print { display: none !important; }
    body { background: #FFFFFF !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
`;

/** Forest field + emerald sweep across the top 144 px. */
function HeaderArt() {
  // `preserveAspectRatio="none"` stretches the 794-unit art across whatever the
  // sheet width is, so the same paths also serve the landscape sheet.
  return (
    <svg className="plh-header-art" viewBox={`0 0 ${A4_PX.width} ${HEADER_PX}`} preserveAspectRatio="none" aria-hidden focusable="false">
      <path d={`M0 0 L${A4_PX.width} 0 L${A4_PX.width} 96 C602 126 420 132 258 112 C160 100 74 96 0 106 Z`} fill={C.forest800} />
      <path
        d={`M0 106 C74 96 160 100 258 112 C420 132 602 126 ${A4_PX.width} 96 L${A4_PX.width} 112 C602 142 420 148 258 128 C160 116 74 112 0 122 Z`}
        fill={C.emerald600}
      />
      <path
        d={`M0 122 C74 112 160 116 258 128 C420 148 602 142 ${A4_PX.width} 112 L${A4_PX.width} 120 C602 150 420 156 258 136 C160 124 74 120 0 130 Z`}
        fill={C.emerald400}
      />
    </svg>
  );
}

/** Angled footer ribbon occupying the bottom 12.8 % of the page. */
function FooterArt() {
  const h = 144;
  return (
    <svg className="plh-footer-art" viewBox={`0 0 ${A4_PX.width} ${h}`} preserveAspectRatio="none" aria-hidden focusable="false">
      <path d={`M0 ${h} L0 52 C${A4_PX.width * 0.26} 16 ${A4_PX.width * 0.56} 8 ${A4_PX.width * 0.8} 44 C${A4_PX.width * 0.88} 56 ${A4_PX.width * 0.95} 60 ${A4_PX.width} 50 L${A4_PX.width} ${h} Z`} fill={C.forest800} />
      <path
        d={`M0 52 C${A4_PX.width * 0.26} 16 ${A4_PX.width * 0.56} 8 ${A4_PX.width * 0.8} 44 C${A4_PX.width * 0.88} 56 ${A4_PX.width * 0.95} 60 ${A4_PX.width} 50 L${A4_PX.width} 38 C${A4_PX.width * 0.95} 48 ${A4_PX.width * 0.88} 44 ${A4_PX.width * 0.8} 32 C${A4_PX.width * 0.56} -4 ${A4_PX.width * 0.26} 4 0 40 Z`}
        fill={C.emerald400}
      />
    </svg>
  );
}

export interface PluckLetterheadWebSheetProps {
  /** Document type printed in the header badge, e.g. "COMMERCIAL INVOICE". */
  docType: string;
  /** Document reference, printed under the badge in mono. */
  reference: string;
  /** Formatted date printed under the reference. */
  date: string;
  /** Body of the document — laid out inside the safe zone. */
  children: ReactNode;
  /** Optional footer override; the legal contact line is always appended. */
  footerNote?: string;
  /** Hide the crest watermark (e.g. a sheet that carries its own watermark). */
  hideWatermark?: boolean;
  /** Optional diagonal status watermark, e.g. "DRAFT / PENDING APPROVAL — DO NOT EXECUTE". */
  diagonalWatermark?: string | null;
  /** Extra classes on the sheet element (never width/height). */
  className?: string;
  /** Print page counter text, e.g. "Page 1 of 2"; optional on screen. */
  pageLabel?: string;
  /**
   * Paper orientation. Portrait is the default A4 letter (794 × 1123 px);
   * landscape is the A4-L sheet (1123 × 794 px) used by the wide Management
   * Accounts pack, and switches `@page` to `A4 landscape`.
   */
  orientation?: 'portrait' | 'landscape';
}

/**
 * One A4 sheet on Pluck Agro stationery — the web/print counterpart to
 * `PluckLetterheadPdfPage`. Wrap any document body in it.
 */
export default function PluckLetterheadWebSheet({
  docType,
  reference,
  date,
  children,
  footerNote,
  hideWatermark = false,
  diagonalWatermark = null,
  className,
  pageLabel,
  orientation = 'portrait',
}: PluckLetterheadWebSheetProps) {
  const landscape = orientation === 'landscape';
  const sheetStyle = landscape
    ? ({ ['--plh-w' as string]: `${A4_PX.height}px`, ['--plh-h' as string]: `${A4_PX.width}px`, ['--plh-page' as string]: 'landscape' } as CSSProperties)
    : undefined;
  return (
    <article
      className={`plh-sheet ${className ?? ''}`.trim()}
      data-letterhead={landscape ? 'pluck-web-a4-landscape' : 'pluck-web-a4'}
      style={sheetStyle}
    >
      <style>{SHEET_CSS}</style>

      {/* ---- Header band: y 0 … 144 px ---------------------------------- */}
      <header className="plh-header">
        <HeaderArt />
        <div className="plh-header-row">
          <div className="plh-brand">
            <PluckAgroCrestLogo height={46} />
            <div>
              <p className="plh-brand-name">{LEGAL_ENTITY_NAME}</p>
              <p className="plh-brand-hub">{BRAND_HUBS[0]}</p>
              <p className="plh-brand-hub">{BRAND_HUBS[1]}</p>
            </div>
          </div>
          <div className="plh-badge">
            <p className="plh-badge-type">{docType}</p>
            <p className="plh-badge-ref">{reference}</p>
            <p className="plh-badge-date">{date}</p>
          </div>
        </div>
      </header>

      {/* ---- Centred crest watermark: 39 % … 63 % ----------------------- */}
      {!hideWatermark && (
        <div className="plh-watermark" aria-hidden>
          <PluckAgroCrestLogo height={300 * (753.8 / 1000)} tint={C.watermark} />
        </div>
      )}

      {/* ---- Diagonal status watermark, when the document carries one ---- */}
      {diagonalWatermark ? (
        <div className="plh-diagonal" aria-hidden data-watermark="true">
          <strong>{diagonalWatermark}</strong>
        </div>
      ) : null}

      {/* ---- Footer ribbon: 87.2 % … 100 % ------------------------------ */}
      <footer className="plh-footer">
        <FooterArt />
        <div className="plh-footer-row">
          <p className="plh-footer-text">
            {LEGAL_ENTITY_NAME} · Official ERP Document{footerNote ? ` · ${footerNote}` : ''} · contact us at: {BRAND_CONTACT_EMAIL}
          </p>
          <p className="plh-footer-meta">
            {pageLabel ? `${pageLabel} · ` : ''}Ref: {reference}
          </p>
        </div>
      </footer>

      {/* ---- Safe content zone: 124 / 112 / 48 / 48 --------------------- */}
      <div className="plh-body">{children}</div>
    </article>
  );
}
