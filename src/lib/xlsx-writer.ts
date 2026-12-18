/**
 * ============================================================================
 *  MINIMAL XLSX WRITER — zero dependencies
 *  ---------------------------------------------------------------------------
 *  Emits a valid OOXML workbook (.xlsx) as a Buffer. A .xlsx is a ZIP of XML
 *  parts; this writer lays down the minimum a spreadsheet application needs to
 *  open it cleanly: [Content_Types].xml, _rels/.rels, xl/workbook.xml,
 *  xl/_rels/workbook.xml.rels, xl/styles.xml, xl/worksheets/sheetN.xml.
 *
 *  Why hand-rolled: the ERP already ships a zero-dependency reader
 *  (`xlsx-reader.ts`); writing the official statement template (/accounting/
 *  bank-feeds/template) must not add a ~1 MB spreadsheet engine to the
 *  serverless bundle. The output is what the reader and every spreadsheet
 *  reads back — numbers as numeric cells, dates as ISO strings (or real
 *  dates via number formats), strings shared-inlined for simplicity.
 *
 *  The writer supports: styled header rows (fill + bold), column widths,
 *  frozen header row, number formats for currency cells, and multiple sheets.
 * ============================================================================
 */

import { deflateRawSync } from 'node:zlib';

export interface XlsxCell {
  /** Raw cell value. Numbers are written as numeric cells; everything else as inline strings. */
  value: string | number | null | undefined;
  /** 0-based style index from `XlsxSheet.styles`. */
  style?: number;
  /** 'number' | 'string' | 'date' forces the cell type when needed. */
  type?: 'number' | 'string' | 'date';
}

export interface XlsxStyle {
  bold?: boolean;
  fontSize?: number;
  color?: string;        // ARGB hex without '#', e.g. 'FFFFFFFF'
  fill?: string;         // background ARGB
  align?: 'left' | 'center' | 'right';
  numFmt?: string;       // e.g. '#,##0.00' or 'DD/MM/YYYY'
  border?: boolean;
  wrap?: boolean;
}

export interface XlsxSheetSpec {
  name: string;
  rows: XlsxCell[][];
  /** Column widths in characters; index 0 = column A. */
  columnWidths?: number[];
  /** Freeze everything above this 0-based row index. Omit to freeze nothing. */
  freezeRows?: number;
  /** Style overrides registered per-sheet; index 0 is this list's first entry (style 1 in the XML; 0 is default). */
  styles?: XlsxStyle[];
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(n: number): string {
  let s = '';
  let i = n;
  do {
    s = String.fromCharCode(65 + (i % 26)) + s;
    i = Math.floor(i / 26) - 1;
  } while (i >= 0);
  return s;
}

interface StyleTable {
  numFmts: Array<{ id: number; code: string }>;
  fonts: XlsxStyle[];
  fills: string[];
  cellXfs: Array<{ fontId: number; fillId: number; align?: string; numFmtId: number; border: boolean; wrap: boolean }>;
}

/** Build a shared style table across all sheets so cell `s=` indexes are global. */
function buildStyleTable(sheets: XlsxSheetSpec[]): StyleTable {
  const fonts: XlsxStyle[] = [{ bold: false, fontSize: 11 }];
  const fills: string[] = ['none', 'none']; // fill 0 = none, fill 1 = gray125 per the spec
  const numFmts: Array<{ id: number; code: string }> = [];
  const nextFmtId = () => 164 + numFmts.length;
  const cellXfs: StyleTable['cellXfs'] = [{ fontId: 0, fillId: 0, numFmtId: 0, border: false, wrap: false }];

  const fontKey = new Map<string, number>();
  const fillKey = new Map<string, number>();
  const fmtKey = new Map<string, number>();

  const ensureFont = (st: XlsxStyle): number => {
    const k = `${st.bold ? 1 : 0}|${st.fontSize ?? 11}|${st.color ?? ''}`;
    const found = fontKey.get(k);
    if (found !== undefined) return found;
    fonts.push({ bold: st.bold, fontSize: st.fontSize ?? 11, color: st.color });
    const id = fonts.length - 1;
    fontKey.set(k, id);
    return id;
  };
  const ensureFill = (st: XlsxStyle): number => {
    if (!st.fill) return 0;
    const found = fillKey.get(st.fill);
    if (found !== undefined) return found;
    fills.push(st.fill);
    const id = fills.length - 1;
    fillKey.set(st.fill, id);
    return id;
  };
  const ensureFmt = (st: XlsxStyle): number => {
    if (!st.numFmt) return 0;
    const found = fmtKey.get(st.numFmt);
    if (found !== undefined) return found;
    const id = nextFmtId();
    numFmts.push({ id, code: st.numFmt });
    fmtKey.set(st.numFmt, id);
    return id;
  };

  // Per-sheet styles get appended in sheet order; a cell's XML style index is
  // the table index (style 0 = default).
  const sheetStyleBase: number[] = [];
  for (const sheet of sheets) {
    sheetStyleBase.push(cellXfs.length);
    for (const st of sheet.styles ?? []) {
      cellXfs.push({
        fontId: ensureFont(st),
        fillId: ensureFill(st),
        align: st.align,
        numFmtId: ensureFmt(st),
        border: Boolean(st.border),
        wrap: Boolean(st.wrap),
      });
    }
  }
  return { numFmts, fonts, fills, cellXfs, sheetStyleBase } as StyleTable & { sheetStyleBase: number[] };
}

function stylesXml(t: StyleTable): string {
  const numFmts = t.numFmts.length
    ? `<numFmts count="${t.numFmts.length}">${t.numFmts.map((f) => `<numFmt numFmtId="${f.id}" formatCode="${esc(f.code)}"/>`).join('')}</numFmts>`
    : '';
  const fonts = t.fonts.map((f) => {
    const size = f.fontSize ?? 11;
    const color = f.color ? `<color rgb="${f.color}"/>` : '<color theme="1"/>';
    return `<font>${f.bold ? '<b/>' : ''}<sz val="${size}"/>${color}<name val="Calibri"/></font>`;
  }).join('');
  const fills = t.fills.map((fill, i) => {
    if (i < 2) return `<fill><patternFill patternType="${fill === 'none' ? 'none' : 'gray125'}"/></fill>`;
    return `<fill><patternFill patternType="solid"><fgColor rgb="${fill}"/><bgColor indexed="64"/></patternFill></fill>`;
  }).join('');
  const borders = '<border><left style="thin"><color rgb="FFDDE3DA"/></left><right style="thin"><color rgb="FFDDE3DA"/></right><top style="thin"><color rgb="FFDDE3DA"/></top><bottom style="thin"><color rgb="FFDDE3DA"/></bottom></border>';
  const cellXfs = t.cellXfs.map((xf) => {
    const attrs = [
      `fontId="${xf.fontId}"`,
      `fillId="${xf.fillId}"`,
      `borderId="${xf.border ? 1 : 0}"`,
      `numFmtId="${xf.numFmtId}"`,
      `xfId="0"`,
      xf.numFmtId ? 'applyNumberFormat="1"' : '',
      xf.fillId ? 'applyFill="1"' : '',
      xf.fontId ? 'applyFont="1"' : '',
      xf.align || xf.wrap ? 'applyAlignment="1"' : '',
    ].filter(Boolean).join(' ');
    const align = xf.align || xf.wrap ? `<alignment${xf.align ? ` horizontal="${xf.align}"` : ''}${xf.wrap ? ' wrapText="1"' : ''}/>` : '';
    return `<xf ${attrs}>${align}</xf>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
${numFmts}
<fonts count="${t.fonts.length}">${fonts}</fonts>
<fills count="${t.fills.length}">${fills}</fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>${borders}</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${t.cellXfs.length}">${cellXfs}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

function sheetXml(sheet: XlsxSheetSpec, base: number): string {
  const rowXml: string[] = [];
  sheet.rows.forEach((row, r) => {
    const cells: string[] = [];
    row.forEach((cell, c) => {
      if (cell === null || cell === undefined) return;
      const ref = `${colLetter(c)}${r + 1}`;
      const styleIdx = cell.style !== undefined && cell.style >= 0 ? base + cell.style : 0;
      const sAttr = styleIdx ? ` s="${styleIdx}"` : '';
      const raw = cell.value;
      if (raw === null || raw === undefined || raw === '') {
        cells.push(`<c r="${ref}"${sAttr}/>`);
        return;
      }
      const forced = cell.type;
      const isNum = forced === 'number' || (forced !== 'string' && typeof raw === 'number');
      if (isNum && Number.isFinite(Number(raw))) {
        cells.push(`<c r="${ref}"${sAttr}><v>${Number(raw)}</v></c>`);
      } else {
        cells.push(`<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${esc(String(raw))}</t></is></c>`);
      }
    });
    rowXml.push(`<row r="${r + 1}">${cells.join('')}</row>`);
  });

  const cols = sheet.columnWidths && sheet.columnWidths.length
    ? `<cols>${sheet.columnWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : '';
  const pane = sheet.freezeRows && sheet.freezeRows > 0
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${sheet.freezeRows}" topLeftCell="A${sheet.freezeRows + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
${pane}
<sheetFormatPr defaultRowHeight="15"/>
${cols}
<sheetData>${rowXml.join('')}</sheetData>
</worksheet>`;
}

// ---------------------------------------------------------------------------
//  ZIP writer (deflate)
// ---------------------------------------------------------------------------

interface ZipFile { name: string; data: Buffer }

const CRC_TABLE: number[] = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) crc = CRC_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(files: ZipFile[]): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const compressed = deflateRawSync(file.data);
    const crc = crc32(file.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);          // version needed
    local.writeUInt16LE(0, 6);           // flags
    local.writeUInt16LE(8, 8);           // deflate
    local.writeUInt16LE(0, 10);          // time
    local.writeUInt16LE(0x21, 12);       // date (1980-01-01)
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);          // extra len
    chunks.push(local, nameBuf, compressed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);             // version made by
    cd.writeUInt16LE(20, 6);             // version needed
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x21, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(file.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, centralBuf, eocd]);
}

// ---------------------------------------------------------------------------
//  Public API
// ---------------------------------------------------------------------------

export function buildXlsx(sheets: XlsxSheetSpec[]): Buffer {
  const table = buildStyleTable(sheets) as StyleTable & { sheetStyleBase: number[] };
  const base = table.sheetStyleBase;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n')}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>
${sheets.map((s, i) => `<sheet name="${esc(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('\n')}
</sheets>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('\n')}
<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const files: ZipFile[] = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbook, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(stylesXml(table), 'utf8') },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: Buffer.from(sheetXml(s, base[i] ?? 0), 'utf8') })),
  ];
  return zip(files);
}
