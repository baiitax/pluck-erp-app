import { renderToStaticMarkup } from 'react-dom/server.edge';

import { FONT_STACK } from '@/lib/typography';

import DocumentViewDispatcher, { type DocumentBody } from '@/components/documents/DocumentViewDispatcher';
import { bodyTitle, loadDocumentBody } from '@/lib/documents/body';
import type { DocType } from '@/lib/documents/loaders';

/**
 * Render a document to a complete, standalone HTML file.
 *
 * Not a re-implementation: it calls the same `loadDocument` and the same
 * `DocumentView` the page uses, so a snapshot cannot drift from the screen.
 *
 * Why not simply capture the page's HTML? Because Next streams: the first flush
 * carries the route's `loading.tsx` skeleton and the real markup arrives later
 * as a React payload that only a browser can apply. An archived copy of that is
 * a spinner. Rendering to a string gives the paper, not the scaffolding.
 */

/** Print-first base styles, independent of the app's layout shell. */
const BASE_CSS = `
  @page { size: A4; margin: 12mm; }
  html, body { margin: 0; padding: 0; background: #fff; }
  body { font-family: ${FONT_STACK.sans}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .snapshot .pluck-mono, .snapshot .num, .snapshot .tabular { font-family: ${FONT_STACK.mono}; }
  .snapshot { padding: 20px 16px; }
  .snapshot .tabular { font-variant-numeric: tabular-nums; }
  .snapshot .num { text-align: right; }
  @media print { .snapshot { padding: 0; } }
`;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * The app's compiled stylesheet, inlined so the file needs no network at all.
 * The hrefs are read from a cheap page (the sign-in screen) rather than
 * hardcoded, so a Tailwind rebuild cannot silently leave a snapshot unstyled.
 */
async function fetchAppCss(origin: string): Promise<string> {
  try {
    const page = await fetch(`${origin}/login`, { cache: 'no-store' });
    if (!page.ok) return '';
    const html = await page.text();
    const hrefs = [...html.matchAll(/<link[^>]+rel=["']stylesheet["'][^>]*href=["']([^"']+)["']/gi)]
      .map((match) => match[1])
      .filter((href): href is string => Boolean(href));
    const absolute = hrefs.map((href) => (/^https?:\/\//i.test(href) ? href : `${origin}${href.startsWith('/') ? '' : '/'}${href}`));
    const sheets = await Promise.all(
      absolute.map(async (href) => {
        try {
          const response = await fetch(href, { cache: 'no-store' });
          return response.ok ? await response.text() : '';
        } catch {
          return '';
        }
      }),
    );
    return sheets.filter(Boolean).join('\n');
  } catch {
    return '';
  }
}

export type RenderOutcome =
  | { ok: true; html: string; title: string }
  | { ok: false; error: 'DOCUMENT_NOT_FOUND' | 'RENDER_FAILED' };

export async function renderDocumentHtml(origin: string, type: DocType, id: string): Promise<RenderOutcome> {
  let body: DocumentBody;
  try {
    body = await loadDocumentBody(type, id);
  } catch (error) {
    const code = (error as { code?: string })?.code;
    return { ok: false, error: code === 'P2025' ? 'DOCUMENT_NOT_FOUND' : 'RENDER_FAILED' };
  }

  let markup: string;
  try {
    markup = renderToStaticMarkup(<DocumentViewDispatcher body={body} />);
  } catch {
    return { ok: false, error: 'RENDER_FAILED' };
  }

  const css = await fetchAppCss(origin);
  const meta = bodyTitle(body);
  const title = `${meta.title} · ${meta.reference}`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${css}</style>
<style>${BASE_CSS}</style>
</head>
<body class="snapshot">
${markup}
</body>
</html>`;

  return { ok: true, html, title };
}
