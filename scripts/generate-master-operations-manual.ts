/**
 * ============================================================================
 *  MASTER SYSTEM OPERATIONS MANUAL — assembler & Markdown→HTML renderer
 *  ---------------------------------------------------------------------------
 *  `npx tsx scripts/generate-master-operations-manual.ts`
 *
 *  Produces
 *    docs/manuals/Pluck_Agro_ERP_Complete_Master_Operations_Manual.md
 *        the companion, plain-Markdown manual (single source of truth)
 *    docs/manuals/_manual.body.html       chapters, rendered
 *    docs/manuals/_manual.front.html      cover + document control + TOC
 *
 *  then the Python renderer (`scripts/manual/render_manual.py`) prints the PDF.
 *
 *  The chapter prose lives in `scripts/manual/content/ch*.ts`, one module per
 *  chapter, each exporting a Markdown string.  Nothing here invents a screen
 *  name, a route, a GL code or a formula: every such string is transcribed
 *  from the live source tree (`src/app`, `src/lib/nav.ts`, `src/services/*`,
 *  `prisma/schema.prisma`) and the screenshots come from
 *  `scripts/capture-manual-screenshots.ts` run against the live app.
 * ============================================================================
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

const ROOT = resolve(HERE, '..');
const MANUALS = join(ROOT, 'docs', 'manuals');
const ASSETS = join(ROOT, 'docs', 'manual-assets');
const SHOTS = join(ASSETS, 'screenshots');
const CONTENT = join(ROOT, 'scripts', 'manual', 'content');

// ----------------------------------------------------------------- fixed facts
const VERSION = '1.0';
const ISSUE_DATE = '16 December 2026';
const PRODUCT = 'Pluck Agro ERP';
const COMPANY = 'Pluck Agro Allied Limited';
const CONTACT = 'hello@pluckagroallied.com';

/** Ordered chapter registry — id, numbering, and the module file that holds it. */
const CHAPTERS: Array<{ file: string; num: string; title: string; anchor: string }> = [
  { file: 'ch01', num: '1', title: 'System Overview & The Operating Model', anchor: 'ch1' },
  { file: 'ch02', num: '2', title: 'Roles, Access Matrix & Credentials Directory', anchor: 'ch2' },
  { file: 'ch03', num: '3', title: 'Authentication, Governance & The Lock System', anchor: 'ch3' },
  { file: 'ch04', num: '4', title: 'Executive Suite & CFO Control Center', anchor: 'ch4' },
  { file: 'ch05', num: '5', title: 'Gum Arabic Procurement, Milling & Blind Counts', anchor: 'ch5' },
  { file: 'ch06', num: '6', title: 'Commercial Sales, Export Dossier & Logistics', anchor: 'ch6' },
  { file: 'ch07', num: '7', title: 'Treasury, Bank Mandates, Expenses & Payables', anchor: 'ch7' },
  { file: 'ch08', num: '8', title: 'Poultry Operations & The CFO Farm House', anchor: 'ch8' },
  { file: 'ch09', num: '9', title: 'QuickBooks-Grade Accounting & Statement-Centric Bank Feeds', anchor: 'ch9' },
  { file: 'ch10', num: '10', title: 'Human Resources, Piece-Rate & Statutory Payroll', anchor: 'ch10' },
  { file: 'ch11', num: '11', title: 'The Formula Compendium', anchor: 'ch11' },
  { file: 'ch12', num: '12', title: 'Troubleshooting, Guardrails & Per-Role Checklists', anchor: 'ch12' },
];

// ------------------------------------------------------------- tiny Markdown→HTML
// Hand-rolled because the app ships no Markdown dependency.  Supports exactly
// the syntax the chapter modules emit: headings, paragraphs, bold/italic/code,
// links, ordered/unordered lists, tables (with cell escapes), images, raw HTML
// blocks (our formula/worked/callout divs), and horizontal rules.

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
/**
 * Escape for HTML *text*, but leave an existing entity reference alone so
 * authored `&amp;` (figure captions, table cells) and `&lt;poId&gt;` inside
 * code markers are not double-escaped.
 */
/** Inline HTML tags the chapter prose is allowed to carry verbatim. */
const ALLOWED_TAG = /^<\/?(?:b|strong|em|i|br|span|code|sub|sup)(?:\s[^>]*)?\/?>/i;
const esc = (s: string) =>
  s.replace(/&(?!#?\w+;)|<[^>]*>?|[>"]/g, (c) => {
    if (c[0] === '<' && ALLOWED_TAG.test(c)) return c;
    return c.replace(/[&<>"]/g, (ch) => ESC[ch]!);
  });

/**
 * Inline spans: [[code]] (inline code marker), **bold**, *italic*, [text](url).
 *
 * The chapter prose is authored Markdown; a small amount of raw HTML is
 * intentional (tables carry <b>, <br>, <span class="pwd">, &amp; entities) so
 * the escaper preserves entity references and a whitelist of inline tags
 * rather than double-escaping them.
 */
function inline(src: string): string {
  const codes: string[] = [];
  let s = src.replace(/\[\[([^\]]+)\]\]/g, (_m, c) => {
    codes.push(c);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, text, href) => `<a href="${href}">${text}</a>`);
  s = s.replace(/\u0000(\d+)\u0000/g, (_m, i) => `<code>${esc(codes[Number(i)]!)}</code>`);
  return s;
}

/** Slug for heading ids (stable — used by the TOC and the PDF outline). */
function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70);
}

interface RenderResult {
  html: string;
  /** Chapter + sub-heading outline for the front matter TOC. */
  headings: Array<{ level: number; text: string; id: string }>;
}

function renderMarkdown(md: string, chapterAnchor?: string): RenderResult {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  const headings: RenderResult['headings'] = [];

  let i = 0;
  let openChapter = false;
  const closeChapter = () => {
    if (openChapter) {
      out.push('</section>');
      openChapter = false;
    }
  };

  while (i < lines.length) {
    const line = lines[i]!;

    // ---- page-break marker ------------------------------------------------
    if (line.trim() === '<div class="pagebreak"></div>') {
      out.push('<div class="pagebreak"></div>');
      i++;
      continue;
    }

    // ---- raw HTML block (callout / formula / worked / p / div) ------------
    if (/^<(div|p|section|figure|table)\b/.test(line.trim())) {
      const tag = line.trim().match(/^<(\w+)/)![1]!;
      const buf: string[] = [];
      let depth = 0;
      const open = new RegExp(`<${tag}\\b`, 'gi');
      const close = new RegExp(`</${tag}>`, 'gi');
      while (i < lines.length) {
        const l = lines[i]!;
        buf.push(l);
        depth += (l.match(open) ?? []).length;
        depth -= (l.match(close) ?? []).length;
        i++;
        if (depth <= 0) break;
      }
      out.push(buf.join('\n'));
      continue;
    }

    // ---- headings ---------------------------------------------------------
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const level = h[1]!.length;
      // A chapter h1 is "…</span>Title"; insert a space so the PDF running head
      // string ("Chapter 2Roles…") reads correctly.
      let raw = h[2]!.trim();
      if (level === 1) raw = raw.replace(/<\/span>(?=\S)/, '</span> ');
      const id = slug(raw) || `h-${headings.length}`;
      const text = raw.replace(/<[^>]+>/g, '').trim();
      headings.push({ level, text, id });
      if (level === 1) {
        closeChapter();
        // A chapter h1 carries its own <span class="chnum"> markup; leave raw.
        // The section id is the registry anchor (ch1, ch2, …) so the front
        // matter's "Chapter N" links resolve to the chapter head.
        const anchor = chapterAnchor ?? id;
        out.push(`<section class="chapter" id="${anchor}">`);
        openChapter = true;
        out.push(`<span class="chapter-marker">@@CH:${anchor}@@</span>`);
        out.push(`<h1 id="${anchor}-h">${raw}</h1>`);
      } else {
        out.push(`<h${level} id="${id}">${inline(raw)}</h${level}>`);
      }
      i++;
      continue;
    }

    // ---- horizontal rule --------------------------------------------------
    if (/^---+$/.test(line.trim())) {
      out.push('<hr>');
      i++;
      continue;
    }

    // ---- table ------------------------------------------------------------
    if (/^\|.*\|$/.test(line.trim()) && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1]!.trim())) {
      const parseRow = (l: string) =>
        l
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(line);
      i += 2; // skip header + separator
      const body: string[][] = [];
      while (i < lines.length && /^\|.*\|$/.test(lines[i]!.trim())) {
        body.push(parseRow(lines[i]!));
        i++;
      }
      out.push('<table>');
      out.push('<thead><tr>' + headers.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead>');
      out.push('<tbody>');
      for (const r of body) {
        out.push('<tr>' + r.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>');
      }
      out.push('</tbody></table>');
      continue;
    }

    // ---- image ------------------------------------------------------------
    const img = line.match(/^!\[(.*?)\]\((.+?)\)\s*$/);
    if (img) {
      const alt = img[1]!;
      const src = img[2]!;
      out.push(`<figure class="fig"><img src="${src}" alt="${esc(alt)}"></figure>`);
      i++;
      continue;
    }

    // ---- lists ------------------------------------------------------------
    if (/^(\s*)([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>`);
      while (i < lines.length && /^(\s*)([-*]|\d+\.)\s+/.test(lines[i]!)) {
        const item = lines[i]!.replace(/^(\s*)([-*]|\d+\.)\s+/, '');
        out.push(`<li>${inline(item)}</li>`);
        i++;
      }
      out.push(`</${tag}>`);
      continue;
    }

    // ---- blank ------------------------------------------------------------
    if (line.trim() === '') {
      i++;
      continue;
    }

    // ---- paragraph (gather until blank / block start) ---------------------
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== '' &&
      !/^(#{1,4})\s/.test(lines[i]!) &&
      !/^!\[/.test(lines[i]!) &&
      !/^\|.*\|$/.test(lines[i]!.trim()) &&
      !/^<(div|p|section|figure|table)\b/.test(lines[i]!.trim()) &&
      !/^(\s*)([-*]|\d+\.)\s+/.test(lines[i]!) &&
      !/^---+$/.test(lines[i]!.trim())
    ) {
      para.push(lines[i]!);
      i++;
    }
    if (para.length) {
      const text = para.join(' ');
      // A lone caption paragraph after an image already sits in a <p>; keep it.
      out.push(`<p>${inline(text)}</p>`);
    }
  }
  closeChapter();
  return { html: out.join('\n'), headings };
}

/**
 * Post-process the rendered HTML: chapter prose written inside raw-HTML blocks
 * (callouts, figures, worked examples) and inside image `alt` attributes is
 * not passed through `inline()`, so any `[[code]]` marker there survives. Strip
 * it inside alt text and render it as <code> everywhere else.
 */
/**
 * Post-process: the `worked()` helper emits a raw `<div>` block whose body is
 * Markdown (paragraphs, a table, bold). Raw blocks are passed through verbatim
 * by the block parser, so this pass converts the two Markdown constructs that
 * appear inside them — pipe tables and **bold** — into HTML, leaving `<pre>`
 * (formula code) untouched.
 */
function resolveInnerMarkdown(html: string): string {
  const parts = html.split(/(<pre[\s\S]*?<\/pre>)/);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part; // inside <pre> — leave verbatim
      let out = part;
      // pipe tables: header row, separator row, body rows
      out = out.replace(
        /(^|\n)(\|[^\n]*\|)\n\|[-\s:|]+\|\n((?:\|[^\n]*\|\n?)*)/g,
        (_m, pre: string, headerRow: string, bodyRows: string) => {
          const cells = (row: string) =>
            row
              .trim()
              .replace(/^\||\|$/g, '')
              .split('|')
              .map((c) => inline(c.trim()));
          const headers = cells(headerRow);
          const rows = bodyRows
            .trim()
            .split('\n')
            .filter((l) => l.trim())
            .map((l) => cells(l));
          const htmlTable =
            '<table><thead><tr>' +
            headers.map((c) => `<th>${c}</th>`).join('') +
            '</tr></thead><tbody>' +
            rows.map((r) => '<tr>' + r.map((c) => `<td>${c}</td>`).join('') + '</tr>').join('') +
            '</tbody></table>\n';
          return pre + htmlTable;
        },
      );
      // bold (only outside tags: the pattern below requires **text** with no < in it)
      out = out.replace(/\*\*([^*<>\n]+)\*\*/g, '<strong>$1</strong>');
      return out;
    })
    .join('');
}

function resolveCodeMarkers(html: string): string {
  return html
    .replace(/alt="([^"]*)"/g, (_m, alt: string) => `alt="${alt.replace(/\[\[([^\]]+)\]\]/g, '$1')}"`)
    .replace(/\[\[([^\]\n]+)\]\]/g, (_m, c: string) => `<code>${esc(c)}</code>`);
}

// ------------------------------------------------------------------ front matter

/** The cover, document control block and table of contents — as HTML. */
function buildFrontMatter(toc: Array<{ num: string; title: string; anchor: string; subs: Array<{ text: string; id: string }> }>): string {
  const logoSrc = existsSync(join(ROOT, 'public', 'brand', 'pluck-agro-logo.jpg'))
    ? join(ROOT, 'docs', 'manual-assets', 'brand-logo.jpg')
    : '';
  const logo = logoSrc ? 'brand-logo.jpg' : '';
  const coverLogo = logo
    ? `<img class="cover-logo" src="${logo}" alt="Pluck Agro Allied Limited">`
    : `<div style="font-size:20pt;font-weight:700;color:#fff">PLUCK AGRO</div>`;

  const chapterBlocks = toc
    .map(
      (c) => `
    <div class="toc-ch"><a class="n" href="#${c.anchor}">Chapter ${c.num}</a><a class="t" href="#${c.anchor}">${esc(c.title)}</a></div>
    <div class="toc-sub">${c.subs
      .slice(0, 14)
      .map((s) => `<a href="#${s.id}">${esc(s.text)}</a>`)
      .join('')}</div>`,
    )
    .join('\n');

  return `
<div class="cover">
  <div class="cover-band"></div>
  <div class="cover-inner">
    ${coverLogo}
    <div class="cover-kicker">Pluck Agro Allied Limited</div>
    <h1 class="cover-title">Master System<br>Operations <span>Manual</span></h1>
    <div class="cover-sub">The complete operating reference for the Pluck Agro ERP — every module, every role, every formula, and every guardrail that stands between a number and a decision.</div>
    <div class="cover-rule"></div>
    <div class="cover-meta">
      <b>Edition</b> &nbsp;v${VERSION} &nbsp;·&nbsp; ${ISSUE_DATE}<br>
      <b>Scope</b> &nbsp;Procurement · Milling · Sales &amp; Export · Treasury · Poultry · Accounting · HR &amp; Payroll<br>
      <b>Prepared by</b> &nbsp;Pluck Agro Allied Limited — Systems &amp; Controls<br>
      <b>Support</b> &nbsp;${CONTACT}
    </div>
  </div>
  <div class="cover-badges">
    <span class="cover-badge">12 Chapters</span>
    <span class="cover-badge">Live-Verified</span>
  </div>
  <div class="cover-foot">
    <span>${COMPANY} · ${PRODUCT}</span>
    <span>${CONTACT}</span>
  </div>
</div>

<div class="frontmatter">
  <div class="fm-title">Document Control</div>
  <div class="fm-rule"></div>
  <div class="dcgrid">
    <div class="dc"><div class="k">Document title</div><div class="v">Master System Operations Manual</div></div>
    <div class="dc"><div class="k">Version</div><div class="v">v${VERSION}</div></div>
    <div class="dc"><div class="k">Issue date</div><div class="v">${ISSUE_DATE}</div></div>
    <div class="dc"><div class="k">Classification</div><div class="v">Internal — Operational</div></div>
    <div class="dc"><div class="k">Owner</div><div class="v">Systems &amp; Controls, ${COMPANY}</div></div>
    <div class="dc"><div class="k">Contact</div><div class="v">${CONTACT}</div></div>
    <div class="dc"><div class="k">System under test</div><div class="v">${PRODUCT} (Next.js 16 · Prisma · PostgreSQL)</div></div>
    <div class="dc"><div class="k">Verification basis</div><div class="v">Read against live source + live app, 16 Dec 2026</div></div>
  </div>

  <h2 style="border:0;padding:0;margin:14pt 0 6pt 0">How to use this manual</h2>
  <p>This manual is written for the people who actually operate the system: the <strong>Director</strong> who signs, the <strong>CFO</strong> who reconciles, the <strong>HOD</strong> who receives stock, the <strong>Operations staff</strong> who weigh and clean, the <strong>Farm Manager</strong> who logs the flock, the <strong>Accountant</strong> who closes the books, and the <strong>HR Manager</strong> who runs payroll. Each chapter opens with the decision the module protects, then walks the screens, the fields, the posting rules and the reports.</p>
  <p>Three conventions run throughout. <strong>Formulae</strong> are transcribed verbatim from <code>src/services/*</code> and shown in boxed panels with their exact rounding. <strong>Worked examples</strong> carry a realistic Naira, USD or kilogram figure through the arithmetic so you can check a screen against the maths. <strong>Guardrails</strong> quote the actual messages the system refuses with — if you see that wording on screen, this manual tells you what it means and what to do.</p>

  <div class="callout callout-warn">
    <span class="callout-title">Credentials in Chapter 2</span>
    <p>Chapter 2 carries a <strong>verification credentials directory</strong>: one pre-provisioned account per role, created specifically so that training, audit and acceptance testing can be performed without disturbing live business data. Every password in that table was verified against the live authentication path. <strong>These are training credentials.</strong> They must be rotated before any use outside a controlled training or audit session, and they must never be shared beyond the named role holder.</p>
  </div>

  <div class="pagebreak"></div>
  <div class="fm-title">Contents</div>
  <div class="fm-rule"></div>
  <div class="toc">
    ${chapterBlocks}
  </div>
</div>
`;
}

// ------------------------------------------------------------------ assembly

async function main(): Promise<void> {
  mkdirSync(MANUALS, { recursive: true });

  const toc: Array<{ num: string; title: string; anchor: string; subs: Array<{ text: string; id: string }> }> = [];
  const mdParts: string[] = [];
  const htmlParts: string[] = [];
  const missingFigures = new Set<string>();

  mdParts.push(
    `# ${PRODUCT} — Master System Operations Manual\n\n` +
      `**Version** v${VERSION} · **Issued** ${ISSUE_DATE} · **Owner** Systems & Controls, ${COMPANY} · **Contact** ${CONTACT}\n\n` +
      `> The complete operating reference for the Pluck Agro ERP — every module, every role, every formula, and every guardrail.\n`,
  );

  for (const ch of CHAPTERS) {
    const file = join(CONTENT, `${ch.file}.ts`);
    if (!existsSync(file)) {
      console.warn(`… chapter module missing: ${ch.file}.ts (skipped)`);
      continue;
    }
    const mod = await import(pathToFileURL(file).href);
    const markdown: string = typeof mod.default === 'function' ? await mod.default() : (mod.default ?? mod.CHAPTER ?? '');
    if (!markdown || !markdown.trim()) {
      console.warn(`… chapter module empty: ${ch.file}.ts (skipped)`);
      continue;
    }

    // Verify every figure in this chapter exists on disk before rendering.
    for (const m of markdown.matchAll(/\]\(screenshots\/([^)]+)\)/g)) {
      if (!existsSync(join(SHOTS, m[1]!))) missingFigures.add(m[1]!);
    }

    const rendered = renderMarkdown(markdown, ch.anchor);
    htmlParts.push(resolveInnerMarkdown(resolveCodeMarkers(rendered.html)));
    mdParts.push(markdown);

    // Fill the TOC: chapter-level from the registry, sub-headings from the h2s.
    const subs = rendered.headings
      .filter((h) => h.level === 2)
      .map((h) => ({ text: h.text.replace(/^Chapter\s+\d+\s*/, ''), id: h.id }));
    toc.push({ num: ch.num, title: ch.title, anchor: ch.anchor, subs });
  }

  const allowMissing = process.argv.includes('--allow-missing');
  if (missingFigures.size) {
    if (allowMissing) {
      console.warn(`! ${missingFigures.size} figure(s) not yet captured (allowed by --allow-missing): ${[...missingFigures].join(', ')}`);
    } else {
    throw new Error(
      `Figures referenced by the manual but not present in docs/manual-assets/screenshots:\n  ` +
        [...missingFigures].join('\n  ') +
        `\nRun: npx tsx scripts/capture-manual-screenshots.ts`,
    );
    }
  }

  // Companion Markdown · chapters rendered to HTML body · front matter
  // The chapter modules write inline code as [[symbol]] so it survives the
  // TypeScript template literals; the companion .md turns it back into
  // ordinary backtick code spans.
  const md = (mdParts.join('\n\n---\n\n') + '\n').replace(/\[\[([^\]\n]+)\]\]/g, (_m, c: string) => '`' + c + '`');
  writeFileSync(join(MANUALS, 'Pluck_Agro_ERP_Complete_Master_Operations_Manual.md'), md, 'utf-8');
  writeFileSync(join(MANUALS, '_manual.body.html'), htmlParts.join('\n'), 'utf-8');
  writeFileSync(join(MANUALS, '_manual.front.html'), buildFrontMatter(toc), 'utf-8');

  const figCount = [...md.matchAll(/\]\(screenshots\/([^)]+)\)/g)].length;
  const uniqueFig = new Set([...md.matchAll(/\]\(screenshots\/([^)]+)\)/g)].map((m) => m[1]!)).size;
  console.log(`✓ Markdown  → docs/manuals/Pluck_Agro_ERP_Complete_Master_Operations_Manual.md (${(md.length / 1024).toFixed(0)} KB)`);
  console.log(`✓ HTML body → docs/manuals/_manual.body.html · ${toc.length} chapters`);
  console.log(`✓ Figures   → ${figCount} placements across ${uniqueFig} distinct screenshots`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
