/**
 * ============================================================================
 *  MINIMAL XLSX READER — zero dependencies
 *  ---------------------------------------------------------------------------
 *  A .xlsx file is a ZIP archive of XML parts. This reader pulls the raw bytes
 *  of `xl/workbook.xml`, `xl/_rels/workbook.xml.rels`, `xl/sharedStrings.xml`
 *  and the requested `xl/worksheets/sheetN.xml`, then walks the sheet XML with
 *  a small tokeniser. It is deliberately read-only and structural: no formula
 *  evaluation, no styling.
 *
 *  Why not a library: the ERP runs on a 2 MB serverless bundle; a full
 *  spreadsheet engine is ~1 MB of code to read a bank statement. What a
 *  statement needs is dates, numbers, strings and empty cells — that is all
 *  this returns, normalised to strings so the CSV path and the XLSX path feed
 *  the same parser.
 *
 *  Supported: .xlsx / .xlsm (OOXML). NOT supported: legacy binary .xls — the
 *  caller rejects it with a clear message.
 * ============================================================================
 */

export class XlsxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XlsxError';
  }
}

// ---------------------------------------------------------------------------
//  ZIP — central directory walk + stored/deflate extraction
// ---------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

function readU16(buf: Buffer, off: number): number {
  return buf[off]! | (buf[off + 1]! << 8);
}
function readU32(buf: Buffer, off: number): number {
  return (buf[off]! | (buf[off + 1]! << 8) | (buf[off + 2]! << 16) | (buf[off + 3]! << 24)) >>> 0;
}

function readZipEntries(buf: Buffer): Map<string, ZipEntry> {
  // The end-of-central-directory record sits in the last 64 KB (a comment may
  // follow it, up to 65,535 bytes).
  const minEocd = Math.max(0, buf.length - 65_557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minEocd; i -= 1) {
    if (readU32(buf, i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new XlsxError('This file is not a valid .xlsx workbook (no ZIP directory).');
  const total = readU16(buf, eocd + 10);
  const cdOffset = readU32(buf, eocd + 16);
  const entries = new Map<string, ZipEntry>();
  let p = cdOffset;
  for (let i = 0; i < total; i += 1) {
    if (readU32(buf, p) !== SIG_CENTRAL) break;
    const nameLen = readU16(buf, p + 28);
    const extraLen = readU16(buf, p + 30);
    const commentLen = readU16(buf, p + 32);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    entries.set(name, {
      name,
      method: readU16(buf, p + 10),
      compressedSize: readU32(buf, p + 20),
      uncompressedSize: readU32(buf, p + 24),
      localHeaderOffset: readU32(buf, p + 42),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflateRaw(data: Buffer): Promise<Buffer> {
  let zlib: typeof import('node:zlib');
  try {
    zlib = await import('node:zlib');
  } catch {
    throw new XlsxError('The server cannot decompress .xlsx files in this runtime.');
  }
  return new Promise<Buffer>((resolve, reject) => {
    zlib.inflateRaw(data, (err, out) => (err ? reject(new XlsxError('The workbook is corrupt (deflate failed).')) : resolve(out)));
  });
}

async function readEntry(buf: Buffer, entries: Map<string, ZipEntry>, name: string): Promise<string | null> {
  const e = entries.get(name);
  if (!e) return null;
  const lh = e.localHeaderOffset;
  if (readU32(buf, lh) !== SIG_LOCAL) throw new XlsxError('The workbook is corrupt (bad local header).');
  const nameLen = readU16(buf, lh + 26);
  const extraLen = readU16(buf, lh + 28);
  const start = lh + 30 + nameLen + extraLen;
  const raw = buf.subarray(start, start + e.compressedSize);
  if (e.method === 0) return raw.toString('utf8');
  if (e.method === 8) return (await inflateRaw(raw)).toString('utf8');
  throw new XlsxError(`Unsupported ZIP compression method ${e.method}.`);
}

// ---------------------------------------------------------------------------
//  XML — the handful of helpers a sheet needs
// ---------------------------------------------------------------------------

/** Decode the five XML entities Excel writes. */
function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)));
}

/** Concatenate every `<t>` run inside a `<si>` shared-string item. */
function sharedStringText(si: string): string {
  const runs = si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? [];
  return runs.map((r) => decodeXml(r.replace(/<[^>]+>/g, ''))).join('');
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const items = xml.match(/<si[ >][\s\S]*?<\/si>|<si\/>/g) ?? [];
  for (const si of items) out.push(sharedStringText(si));
  return out;
}

/** Column letters → zero-based index (A=0, Z=25, AA=26). */
export function columnIndex(ref: string): number {
  const m = /^([A-Z]+)/i.exec(ref);
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1]!.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/**
 * Excel serial date (1900 system) → ISO `yyyy-mm-dd`.
 * Serial 1 is 1900-01-01 and Excel carries the famous 1900 leap-year bug, so
 * dates after 1900-02-28 are offset by one; the epoch used here is 1899-12-30
 * which bakes that correction in for every modern date.
 */
export function excelSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial <= 0 || serial > 2958465) return null;
  const ms = Math.round((serial - 25569) * 86_400_000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
//  Sheet discovery — workbook.xml + its rels
// ---------------------------------------------------------------------------

export interface SheetInfo {
  name: string;
  /** 1-based sheet number as used in `sheetN.xml`. */
  sheetNo: number;
}

function parseSheets(workbookXml: string, relsXml: string): SheetInfo[] {
  const relTargets = new Map<string, string>();
  const relRe = /<Relationship\b[^>]*>/g;
  let rm: RegExpExecArray | null;
  while ((rm = relRe.exec(relsXml))) {
    const tag = rm[0];
    const id = /Id="([^"]+)"/.exec(tag)?.[1];
    const target = /Target="([^"]+)"/.exec(tag)?.[1];
    if (id && target) relTargets.set(id, target.replace(/^\/?xl\//, '').replace(/^\/+/, ''));
  }
  const sheets: SheetInfo[] = [];
  const sheetRe = /<sheet\b[^>]*>/g;
  let sm: RegExpExecArray | null;
  while ((sm = sheetRe.exec(workbookXml))) {
    const tag = sm[0];
    const name = decodeXml(/name="([^"]*)"/.exec(tag)?.[1] ?? 'Sheet').trim() || 'Sheet';
    const rid = /r:id="([^"]+)"/.exec(tag)?.[1];
    const target = rid ? relTargets.get(rid) : undefined;
    const no = target ? Number(/sheet(\d+)\.xml$/i.exec(target)?.[1] ?? NaN) : NaN;
    if (Number.isFinite(no)) sheets.push({ name, sheetNo: no });
  }
  return sheets;
}

// ---------------------------------------------------------------------------
//  Cell grid
// ---------------------------------------------------------------------------

export interface XlsxSheet {
  name: string;
  /** Row-major cell matrix, every row padded to the widest row. */
  rows: string[][];
  /** Highest column index that actually carries a value (0-based). */
  width: number;
}

function parseSheet(xml: string, shared: string[], dateStyleIds: Set<number>, stylesXml: string | null): string[][] {
  // A styled-but-empty row would otherwise pad the matrix with blank strings.
  void stylesXml;
  const rows: string[][] = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g;
  let rm: RegExpExecArray | null;
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let lastRowIndex = 0;
  while ((rm = rowRe.exec(xml))) {
    const body = rm[2] ?? '';
    // The `r` attribute is the 1-based spreadsheet row. A gap between rows (a
    // blank line in the bank export) must be preserved so that "Excel row N"
    // reported to the accountant is the row they see in the spreadsheet.
    const rowAttr = /\br="(\d+)"/.exec(rm[1] ?? rm[3] ?? '')?.[1];
    const rowNumber = rowAttr ? Number(rowAttr) : lastRowIndex + 1;
    if (!body) { lastRowIndex = rowNumber; continue; }
    const cells: string[] = [];
    let cm: RegExpExecArray | null;
    cellRe.lastIndex = 0;
    while ((cm = cellRe.exec(body))) {
      const attrs = cm[1] ?? '';
      const inner = cm[2] ?? '';
      const ref = /r="([^"]+)"/.exec(attrs)?.[1] ?? '';
      const col = ref ? columnIndex(ref) : cells.length;
      const type = /t="([^"]+)"/.exec(attrs)?.[1] ?? 'n';
      const styleId = Number(/s="(\d+)"/.exec(attrs)?.[1] ?? NaN);
      const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
      const rawV = vMatch ? decodeXml(vMatch[1]!) : '';
      let value = '';
      if (type === 's') {
        const idx = Number(rawV);
        value = Number.isInteger(idx) ? (shared[idx] ?? '') : '';
      } else if (type === 'inlineStr') {
        value = decodeXml((/<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? '').replace(/<[^>]+>/g, ''));
      } else if (type === 'str') {
        value = rawV;
      } else if (type === 'b') {
        value = rawV === '1' ? 'TRUE' : 'FALSE';
      } else if (type === 'e') {
        value = ''; // #N/A, #REF! — a broken formula is not a value
      } else {
        // numeric — a date-styled serial is rendered as an ISO date so the
        // statement date parser sees something it already understands.
        if (rawV !== '' && Number.isFinite(styleId) && dateStyleIds.has(styleId)) {
          const iso = excelSerialToIso(Number(rawV));
          value = iso ?? rawV;
        } else {
          value = rawV;
        }
      }
      while (cells.length < col) cells.push('');
      cells[col] = value;
    }
    // Keep blank rows that sit BETWEEN data (so row indexes stay true to the
    // spreadsheet); drop leading and trailing blanks.
    if (cells.some((c) => c.trim() !== '')) {
      while (lastRowIndex + 1 < rowNumber) { rows.push([]); lastRowIndex += 1; }
      rows.push(cells);
      lastRowIndex = rowNumber;
    } else {
      lastRowIndex = rowNumber;
    }
  }
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  for (const r of rows) while (r.length < width) r.push('');
  return rows;
}

/** Style ids whose number format is a date (builtin 14–22, 27–36, 45–47, or a custom format containing d/m/y). */
function dateStyleIds(stylesXml: string | null): Set<number> {
  const out = new Set<number>();
  if (!stylesXml) return out;
  const customDateFormats = new Set<number>();
  const fmtRe = /<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g;
  let fm: RegExpExecArray | null;
  while ((fm = fmtRe.exec(stylesXml))) {
    const id = Number(fm[1]);
    const code = fm[2]!.toLowerCase();
    if (/[dmy]/.test(code) && !/[#0]/.test(code.replace(/\[[^\]]*\]/g, ''))) customDateFormats.add(id);
  }
  // cellXfs order gives the style index → numFmtId mapping.
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? '';
  const xfRe = /<xf\b[^>]*numFmtId="(\d+)"/g;
  let xm: RegExpExecArray | null;
  let idx = 0;
  while ((xm = xfRe.exec(cellXfs))) {
    const numFmtId = Number(xm[1]);
    const builtinDate = (numFmtId >= 14 && numFmtId <= 22) || (numFmtId >= 27 && numFmtId <= 36) || (numFmtId >= 45 && numFmtId <= 47);
    if (builtinDate || customDateFormats.has(numFmtId)) out.add(idx);
    idx += 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
//  Public API
// ---------------------------------------------------------------------------

export interface XlsxWorkbook {
  sheets: XlsxSheet[];
}

/**
 * Read an .xlsx workbook from a Buffer / Uint8Array.
 * Throws `XlsxError` with a human-readable message on anything malformed.
 */
export async function readXlsx(input: Buffer | Uint8Array): Promise<XlsxWorkbook> {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 22) throw new XlsxError('The uploaded file is empty or truncated.');
  if (buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) {
    throw new XlsxError('That is a legacy .xls workbook. Save it as .xlsx (Excel → File → Save As → Excel Workbook) and upload again.');
  }
  const entries = readZipEntries(buf);
  const workbookXml = await readEntry(buf, entries, 'xl/workbook.xml');
  if (!workbookXml) throw new XlsxError('This workbook has no xl/workbook.xml — it is not an .xlsx file.');
  const relsXml = (await readEntry(buf, entries, 'xl/_rels/workbook.xml.rels')) ?? '';
  const sharedXml = (await readEntry(buf, entries, 'xl/sharedStrings.xml')) ?? '';
  const stylesXml = await readEntry(buf, entries, 'xl/styles.xml');
  const shared = sharedXml ? parseSharedStrings(sharedXml) : [];
  const dateStyles = dateStyleIds(stylesXml);

  const infos = parseSheets(workbookXml, relsXml);
  const sheets: XlsxSheet[] = [];
  for (const info of infos) {
    const xml = await readEntry(buf, entries, `xl/worksheets/sheet${info.sheetNo}.xml`);
    if (!xml) continue;
    const rows = parseSheet(xml, shared, dateStyles, stylesXml);
    if (rows.length === 0) continue;
    const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
    sheets.push({ name: info.name, rows, width });
  }
  if (sheets.length === 0) throw new XlsxError('The workbook contains no readable rows.');
  return { sheets };
}
