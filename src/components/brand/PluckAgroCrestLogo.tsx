import {
  BRAND_COLORS,
  LEGAL_ENTITY_NAME,
  PLUCK_MARK_PATH_DARK,
  PLUCK_MARK_PATH_GREEN,
  PLUCK_MARK_PATH_GREY,
  PLUCK_MARK_VIEWBOX,
} from '@/lib/brand';

/**
 * The crest on its own — the traced horse / leaf / sweep mark, inline vector.
 *
 * `PluckAgroLogo` draws the mark plus the stacked PLUCK / AGRO wordmark; this
 * component is the bare crest for places that already print the legal name in
 * live text beside it (the letterhead header, the portal masthead, the share
 * dialog). Both read the same three traced paths from `src/lib/brand.ts`, so
 * the crest on paper and the crest in the app cannot diverge.
 *
 * Vector only: no <img>, no raster. It stays crisp on a 4K display, in a
 * print preview and in the react-pdf letterhead (which paints the same paths).
 */
export default function PluckAgroCrestLogo({
  height = 40,
  /** Tint for the watermark copy of the crest (stationery wash). */
  tint,
  className,
  title,
}: {
  /** Rendered height in px; width follows the 1000 × 753.8 mark ratio. */
  height?: number;
  /** When set, all three layers paint in this single colour (e.g. watermark). */
  tint?: string;
  className?: string;
  /** Accessible name; omit for decorative instances beside live text. */
  title?: string;
}) {
  const width = (PLUCK_MARK_VIEWBOX.width / PLUCK_MARK_VIEWBOX.height) * height;
  const decorative = !title;
  return (
    <svg
      viewBox={`0 0 ${PLUCK_MARK_VIEWBOX.width} ${PLUCK_MARK_VIEWBOX.height}`}
      width={width}
      height={height}
      className={className}
      role={decorative ? undefined : 'img'}
      aria-label={title ?? undefined}
      aria-hidden={decorative ? true : undefined}
      focusable="false"
      style={{ flex: 'none', display: 'block' }}
    >
      <path d={PLUCK_MARK_PATH_GREY} fill={tint ?? BRAND_COLORS.markGrey} fillRule="evenodd" />
      <path d={PLUCK_MARK_PATH_DARK} fill={tint ?? BRAND_COLORS.forest800} fillRule="evenodd" />
      <path d={PLUCK_MARK_PATH_GREEN} fill={tint ?? BRAND_COLORS.emerald600} fillRule="evenodd" />
      {title ? <title>{title}</title> : null}
    </svg>
  );
}
