/**
 * ============================================================================
 *  TYPOGRAPHY — one stack, everywhere
 *  ---------------------------------------------------------------------------
 *  The company's two faces are configured ONCE here and referenced by every
 *  renderer:
 *
 *    · HTML app + HTML letterhead + HTML snapshots → CSS custom properties
 *      `--font-jakarta` / `--font-jetbrains`, which `next/font` fills in at
 *      build time (see src/app/layout.tsx). No component hardcodes a font stack.
 *    · Server-side PDF → the SAME two families, embedded from the .ttf files in
 *      src/lib/pdf/fonts and registered under `Jakarta` / `Mono`.
 *
 *  Why this file exists: the HTML export letterhead used to hardcode
 *  `Helvetica, Arial, sans-serif` while the PDF embedded Plus Jakarta Sans, so
 *  the on-screen document and the printed document were set in different type.
 *  Both now resolve from the single definition below.
 * ============================================================================
 */

/** The canonical CSS font stacks. Mirrors the `@theme` --font-* tokens. */
export const FONT_STACK = {
  /**
   * UI, headings, prose, document body copy.
   * The `var(--font-jakarta)` resolves inside the app (next/font sets it on
   * <html>); the quoted 'Plus Jakarta Sans' is the family next/font actually
   * registers, so a standalone HTML snapshot — which has no CSS variables —
   * still finds the embedded face, and a browser without it falls back to the
   * system sans rather than to Times.
   */
  sans: 'var(--font-jakarta), "Plus Jakarta Sans", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif',
  /** Every figure, weight, FX rate, SWIFT code and reference code. */
  mono: 'var(--font-jetbrains), "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
} as const;

/** Family names registered with the PDF renderer (src/lib/pdf/fonts.ts). */
export const PDF_FONT = { sans: 'Jakarta', mono: 'Mono' } as const;

/** The Google Fonts families `next/font` must load — one list, one truth. */
export const FONT_FAMILIES = {
  sans: 'Plus Jakarta Sans',
  mono: 'JetBrains Mono',
} as const;

/** Weights actually shipped for the PDF (kept in step with the .ttf files). */
export const FONT_WEIGHTS = { regular: 400, medium: 500, semibold: 600, bold: 700 } as const;
