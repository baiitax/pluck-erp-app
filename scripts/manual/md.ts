/**
 * Small Markdown authoring helpers used by the chapter modules.
 *
 * The manual source is plain Markdown (so the `.md` companion is the single
 * source of truth and diffs cleanly); these helpers just keep the chapter
 * files readable and make figure/formula/callout blocks consistent.
 */

/**
 * A figure: standard Markdown image plus a caption paragraph. The HTML
 * renderer wraps each `<p><img></p>` in a `<figure class="fig">`, and gives
 * phone-width captures the `fig-small` treatment by filename prefix.
 */
export function fig(key: string, caption: string, opts: { num?: string | number; small?: boolean } = {}): string {
  const n = opts.num !== undefined ? `<strong>Figure ${opts.num}.</strong> ` : '';
  return `\n![${caption}](screenshots/${key}.png)\n\n<p class="figcap">${n}${caption}</p>\n`;
}

/** Inline code marker. Chapter prose writes [[symbol]] for \`symbol\`.`/
export function code(raw: string): string {
  return `[[${raw}]]`;
}

/** A formula block — rendered as a monospaced boxed panel in the PDF. */
export function formula(title: string, body: string): string {
  return `\n<div class="formula">\n<div class="formula-title">${title}</div>\n<pre><code>${body.trim()}</code></pre>\n</div>\n`;
}

/** A worked numerical example. */
export function worked(title: string, body: string): string {
  return `\n<div class="worked">\n<div class="worked-title">${title}</div>\n\n${body.trim()}\n</div>\n`;
}

/** A callout: tip | warn | note | danger. */
export function callout(kind: 'tip' | 'warn' | 'note' | 'danger', body: string): string {
  return `\n<div class="callout callout-${kind}">\n${body.trim()}\n</div>\n`;
}

/** A standard Markdown table from a header row + body rows. */
export function table(headers: string[], rows: string[][]): string {
  const esc = (s: string) => s.replace(/\|/g, '\\|');
  const out = [
    `| ${headers.map(esc).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
  ];
  return `\n${out.join('\n')}\n`;
}

/** A page break marker the renderer understands. */
export const PAGEBREAK = '\n<div class="pagebreak"></div>\n';

/** A chapter heading anchor. */
export function chapterTitle(num: string, title: string, lede?: string): string {
  return `\n# <span class="chnum">Chapter ${num}</span>${title}\n${lede ? `\n<p class="lede">${lede}</p>\n` : ''}`;
}

/** A numbered "how to" step list. */
export function steps(items: string[]): string {
  return `\n${items.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n`;
}
