import { BRAND_COLORS, LEGAL_ENTITY_NAME, PLUCK_MARK_PATH_DARK, PLUCK_MARK_PATH_GREEN, PLUCK_MARK_PATH_GREY, PLUCK_MARK_VIEWBOX } from '@/lib/brand';

export type PluckLogoVariant = 'dark' | 'light' | 'monochrome';

/**
 * The Pluck Agro Allied Limited lockup: the traced horse-and-leaf mark with the
 * stacked PLUCK / AGRO wordmark beside it.
 *
 * Vector only — no <img>, no JPEG. The mark is the company's own artwork traced
 * to path data (`src/lib/brand.ts`), so it is crisp on a 4K display and inside a
 * PDF at 300+ DPI. The wordmark is live text in the UI font, so it never needs a
 * font file to render; the PDF renderer draws its own copy with embedded fonts.
 *
 * `variant`:
 *   · dark       — for light surfaces: forest wordmark, full-colour mark
 *   · light      — for the canopy rail / dark mastheads: white wordmark
 *   · monochrome — single-colour mark (inherits `currentColor`)
 */
export default function PluckAgroLogo({
  variant = 'dark',
  height = 34,
  withWordmark = true,
  className,
}: {
  variant?: PluckLogoVariant;
  /** Rendered height in px. Width follows the aspect ratio. */
  height?: number;
  withWordmark?: boolean;
  className?: string;
}) {
  const markHeight = height;
  const markWidth = (PLUCK_MARK_VIEWBOX.width / PLUCK_MARK_VIEWBOX.height) * markHeight;
  const wordHeight = Math.max(11, Math.round(height * 0.42));

  const mono = variant === 'monochrome';
  const ink = variant === 'light' ? '#FFFFFF' : BRAND_COLORS.forest800;
  const accent = variant === 'light' ? '#4ADE80' : BRAND_COLORS.emerald600;

  return (
    <span className={`inline-flex items-center gap-2.5 ${className ?? ''}`} style={{ height }}>
      <svg
        role="img"
        aria-label={withWordmark ? undefined : LEGAL_ENTITY_NAME}
        aria-hidden={withWordmark ? true : undefined}
        viewBox={`0 0 ${PLUCK_MARK_VIEWBOX.width} ${PLUCK_MARK_VIEWBOX.height}`}
        width={markWidth}
        height={markHeight}
        style={{ flex: 'none', display: 'block' }}
      >
        {mono ? (
          <path d={PLUCK_MARK_PATH_DARK} fill="currentColor" fillRule="evenodd" />
        ) : (
          <>
            <path d={PLUCK_MARK_PATH_GREY} fill={BRAND_COLORS.markGrey} fillRule="evenodd" />
            <path d={PLUCK_MARK_PATH_DARK} fill={BRAND_COLORS.forest800} fillRule="evenodd" />
            <path d={PLUCK_MARK_PATH_GREEN} fill={BRAND_COLORS.emerald600} fillRule="evenodd" />
          </>
        )}
      </svg>
      {withWordmark && (
        <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1 }}>
          <span
            style={{
              fontSize: wordHeight,
              fontWeight: 700,
              letterSpacing: '-0.01em',
              color: ink,
            }}
          >
            PLUCK
          </span>
          <span
            style={{
              fontSize: wordHeight * 0.82,
              fontWeight: 600,
              letterSpacing: '0.22em',
              color: accent,
              marginTop: Math.max(1, Math.round(height * 0.04)),
            }}
          >
            AGRO
          </span>
        </span>
      )}
    </span>
  );
}
