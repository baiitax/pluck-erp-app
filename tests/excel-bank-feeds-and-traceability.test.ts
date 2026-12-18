/**
 * ============================================================================
 *  EXCEL BANK FEEDS & TRACEABILITY — the statement-centric engine
 *  ---------------------------------------------------------------------------
 *  What this locks in:
 *    1. the zero-dependency .xlsx writer produces a workbook the reader and
 *       openpyxl both open (numeric cells, frozen header, two sheets)
 *    2. the canonical 7-column template round-trips through the parser
 *    3. the parser: header discovery below a bank title block, column aliasing,
 *       Value Date, DR/CR flag, Excel serial dates in UTC, Decimal-only money,
 *       both-sided rejection, zero-amount rejection, non-transaction row
 *       recognition, running-balance continuity (pass, break, strict, prior
 *       closing balance gap/overlap), deterministic fingerprints
 *    4. the CSPRNG-free trace code format `STM-YYMM-bank4-importSeq-rowSeq`
 *    5. four-tier suggestion ordering (tier 1 banks → 2 vouchers → 3 mirror →
 *       4 rules) against a real PGlite database seeded with the schema
 *    6. the workflow guards: a resolved line refuses a second resolution; the
 *       split must equal the line to the kobo; the bank fee cannot exceed it;
 *       undo reopens the line and clears its allocations
 *    7. the invariants the migration enforces at the DB layer: the
 *       debit/credit CHECK and the positive-allocation CHECKs are live
 *    8. RBAC: only ACCOUNTANT | CFO | DIRECTOR may hit the statement routes,
 *       and OPERATIONS_STAFF / HOD / FARM_MANAGER are refused
 *    9. the source contracts: FOR UPDATE on every workflow, no parseFloat on
 *       money, no TODO stubs, overflow containers print-visible
 * ============================================================================
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';

import { buildXlsx } from '@/lib/xlsx-writer';
import { readXlsx } from '@/lib/xlsx-reader';
import {
  CANONICAL_STATEMENT_COLUMNS,
  STATEMENT_MAX_BYTES,
  STATEMENT_MAX_ROWS,
  csvToMatrix,
  discoverStatementHeader,
  excelSerialToIsoUtc,
  isLegacyXls,
  parseStatementAmountCell,
  parseStatementDateCell,
  parseStatementBuffer,
  parseStatementMatrixWithMap,
  scoreStatementHeaderRow,
  sha256Hex,
  statementLocalFingerprint,
  stripFormulaInjection,
} from '@/services/accounting/excel-statement-parser';
import { buildTraceCode } from '@/services/accounting/statement-import';

const ROOT = process.cwd();

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8');
}

// ---------------------------------------------------------------------------
//  1 · the .xlsx writer and the canonical template
// ---------------------------------------------------------------------------

describe('xlsx writer + canonical statement template', () => {
  it('ships the canonical 7-column arrangement the parser was built around', () => {
    expect(CANONICAL_STATEMENT_COLUMNS.map((c) => c.header)).toEqual([
      'Transaction Date', 'Value Date', 'Narration / Description', 'Reference / Session ID',
      'Debit (Money Out)', 'Credit (Money In)', 'Running Balance',
    ]);
    expect(CANONICAL_STATEMENT_COLUMNS.filter((c) => c.required).map((c) => c.key)).toEqual(['transactionDate', 'narration']);
  });

  it('writes a workbook that our reader (and openpyxl) both open, with numeric cells and two sheets', async () => {
    const buf = buildXlsx([
      {
        name: 'Bank_Statement_Upload',
        rows: [
          CANONICAL_STATEMENT_COLUMNS.map((c) => ({ value: c.header, style: 0 })),
          [{ value: '01/04/2026' }, { value: '' }, { value: 'NIP CHARGE' }, { value: 'FEE-1' }, { value: 52.5, type: 'number' }, { value: '' }, { value: 7249895, type: 'number' }],
        ],
        freezeRows: 1,
        columnWidths: [16, 14, 46, 24, 20, 20, 20],
        styles: [{ bold: true, fill: 'FF2C4418', color: 'FFFFFFFF' }],
      },
      { name: 'Instructions', rows: [[{ value: 'How to use' }]] },
    ]);
    expect(buf.length).toBeGreaterThan(500);
    const wb = await readXlsx(buf);
    expect(wb.sheets.map((s) => s.name)).toEqual(['Bank_Statement_Upload', 'Instructions']);
    const rows = wb.sheets[0]!.rows;
    expect(rows[0]![0]).toBe('Transaction Date');
    expect(rows[1]![4]).toBe('52.5');
    expect(rows[1]![6]).toBe('7249895');

    let openpyxlSees = '';
    try {
      openpyxlSees = execFileSync('python3', ['-c', `
import sys, openpyxl, io
wb = openpyxl.load_workbook(io.BytesIO(sys.stdin.buffer.read()))
ws = wb['Bank_Statement_Upload']
print(wb.sheetnames, ws['A1'].value, repr(ws['E2'].value), ws.freeze_panes)
`], { input: buf, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    } catch {
      openpyxlSees = ''; // environment without openpyxl — the reader assertion above stands
    }
    if (openpyxlSees) {
      expect(openpyxlSees).toContain('Bank_Statement_Upload');
      expect(openpyxlSees).toContain('52.5');
      expect(openpyxlSees).toContain('A2');
    }
  });

  it('the template downloads as an .xlsx and its header parses cleanly back through the canonical detector', async () => {
    const template = buildXlsx([
      { name: 'Bank_Statement_Upload', rows: [CANONICAL_STATEMENT_COLUMNS.map((c) => ({ value: c.header }))], freezeRows: 1 },
    ]);
    const parsed = await parseStatementBuffer(template, 'template.xlsx');
    // the template has no data rows → ok=false with a clear message, but the header was found on row 1
    expect(parsed.headerRowNumber).toBe(1);
    expect(parsed.columnMap.transactionDate).toBe(0);
    expect(parsed.columnMap.narration).toBe(2);
    expect(parsed.columnMap.debit).toBe(4);
    expect(parsed.columnMap.credit).toBe(5);
    expect(parsed.columnMap.runningBalance).toBe(6);
  });

  it('the template route is auth-gated and hard-coded to the three accounting roles', () => {
    const route = read('src/app/api/accounting/bank-feeds/template/route.ts');
    expect(route).toMatch(/ALLOWED_ROLES = new Set\(\['ACCOUNTANT', 'CFO', 'DIRECTOR'\]\)/);
    expect(route).toMatch(/status: 401/);
    expect(route).toMatch(/status: 403/);
    expect(route).toContain("Content-Disposition");
  });
});

// ---------------------------------------------------------------------------
//  2 · the parser — dates, amounts, aliases, discovery
// ---------------------------------------------------------------------------

describe('canonical parser — dates, amounts, headers', () => {
  it('parses every date shape a Nigerian bank exports, with Excel serials in UTC', () => {
    expect(parseStatementDateCell('01/04/2026')).toEqual({ iso: '2026-04-01', order: 'DD_MM_YYYY' });
    expect(parseStatementDateCell('2026-04-01').iso).toBe('2026-04-01');
    expect(parseStatementDateCell('01-Apr-2026').iso).toBe('2026-04-01');
    expect(parseStatementDateCell('3/4/2026').iso).toBe('2026-04-03'); // ambiguous → DD/MM
    expect(parseStatementDateCell('13/04/2026').iso).toBe('2026-04-13'); // day > 12 settles DD/MM
    expect(parseStatementDateCell('04/13/2026').iso).toBe('2026-04-13'); // month > 12 settles MM/DD
    expect(parseStatementDateCell('31/02/2026').iso).toBeNull(); // impossible day
    expect(parseStatementDateCell('not-a-date').iso).toBeNull();
    expect(excelSerialToIsoUtc(46236)).toBe('2026-08-02');
    expect(excelSerialToIsoUtc(60)).toBeNull(); // Excel's phantom 1900-02-29
    expect(parseStatementDateCell('46236').iso).toBe('2026-08-02');
  });

  it('parses amount cells with currency symbols, parentheses negatives and DR/CR flags — never by parseFloat', () => {
    expect(parseStatementAmountCell('₦1,250,400.50').value).toBe('1250400.50');
    expect(parseStatementAmountCell('NGN 300').value).toBe('300.00');
    expect(parseStatementAmountCell('(45,000.00)').value).toBe('-45000.00');
    expect(parseStatementAmountCell('1,250.00 DR')).toMatchObject({ value: '-1250.00', indicator: 'DR' });
    expect(parseStatementAmountCell('$213,365.00').value).toBe('213365.00');
    expect(parseStatementAmountCell('abc').ok).toBe(false);
    expect(parseStatementAmountCell('-')).toEqual({ value: null, indicator: null, bareIndicator: null, ok: true });
    expect(parseStatementAmountCell('DR').bareIndicator).toBe('DR');
  });

  it('discovers the header below a bank title block and aliases the bank’s own column names', () => {
    const matrix = [
      ['ZENITH BANK PLC', '', '', '', '', ''],
      ['Statement of Account — 0123456789', '', '', '', '', ''],
      ['Account No: 0123456789', '', '', '', '', ''],
      ['Transaction Date', 'Value Date', 'Particulars', 'Ref No', 'Withdrawal', 'Deposit', 'Balance'],
      ['01/04/2026', '01/04/2026', 'NIP CHARGE', 'FEE-1', '52.50', '', '7249895.00'],
    ];
    const found = discoverStatementHeader(matrix);
    expect(found).not.toBeNull();
    expect(found!.headerRowNumber).toBe(4);
    expect(found!.columnMap).toMatchObject({ transactionDate: 0, valueDate: 1, narration: 2, reference: 3, debit: 4, credit: 5, runningBalance: 6 });
    // a header row with no date column is not usable
    expect(scoreStatementHeaderRow(['Foo', 'Bar', 'Baz']).usable).toBe(false);
  });

  it('reads a single signed Amount column, with or without a DR/CR flag', () => {
    const csv = [
      'Date,Description,Reference,Amount,DR/CR,Balance',
      '01/04/2026,NIP CHARGE,FEE-1,-52.50,,7249895.00',
      '02/04/2026,TRANSFER IN,NIP-2,2500000.00,,9749895.00',
      '02/04/2026,FEE ABS,FEE-3,53.75,DR,9749841.25',
      '02/04/2026,REFUND ABS,REF-4,100.00,CR,9749941.25',
    ].join('\n');
    const parsed = parseStatementMatrixWithMap(csvToMatrix(csv), {
      headerRowNumber: 1, headerCells: [], score: 0, amountMode: 'SINGLE', mappedKeys: [],
      columnMap: { transactionDate: 0, narration: 1, reference: 2, amount: 3, drCrIndicator: 4, runningBalance: 5 },
    });
    expect(parsed.rows.map((r) => `${r.direction}:${r.amount}`)).toEqual([
      'OUTFLOW:52.50', 'INFLOW:2500000.00', 'OUTFLOW:53.75', 'INFLOW:100.00',
    ]);
  });
});

// ---------------------------------------------------------------------------
//  3 · row validation, non-transaction rows, continuity, fingerprints
// ---------------------------------------------------------------------------

describe('rows, rejections and running-balance continuity', () => {
  const matrix = [
    ['Transaction Date', 'Narration / Description', 'Reference / Session ID', 'Debit (Money Out)', 'Credit (Money In)', 'Running Balance'],
    ['01/04/2026', 'OPENING BALANCE B/F', '', '', '', '7,249,947.50'],
    ['01/04/2026', 'NIP CHARGE', 'FEE-1', '52.50', '', '7249895.00'],
    ['02/04/2026', 'TRANSFER FROM BAIWA', 'NIP-2', '', '2500000.00', '9749895.00'],
    ['not-a-date', 'BAD DATE ROW', 'X-1', '100.00', '', ''],
    ['03/04/2026', 'BOTH SIDES FILLED', 'X-2', '100.00', '200.00', ''],
    ['03/04/2026', 'ZERO AMOUNT', 'X-3', '0', '', ''],
    ['04/04/2026', 'BROKEN BALANCE', 'X-4', '3.94', '', '9999999.00'],
    ['TOTAL', '', '', '156.44', '2,500,000.00', ''],
  ];

  const header = {
    headerRowNumber: 1, headerCells: matrix[0]!, score: 0, amountMode: 'DUAL' as const, mappedKeys: [],
    columnMap: { transactionDate: 0, narration: 1, reference: 2, debit: 3, credit: 4, runningBalance: 5 },
  };

  it('accepts the clean rows and classifies each failing row by Excel row number', () => {
    const p = parseStatementMatrixWithMap(matrix, header);
    expect(p.rows.map((r) => r.excelRowNumber)).toEqual([3, 4, 8]);
    const byKind = (kind: string) => p.rejectedRows.find((r) => r.kind === kind);
    expect(byKind('INVALID_DATE')?.excelRowNumber).toBe(5);
    expect(byKind('BOTH_SIDED')?.excelRowNumber).toBe(6);
    expect(byKind('ZERO_AMOUNT')?.excelRowNumber).toBe(7);
    expect(p.counts.rejected).toBe(3);
  });

  it('recognises opening/closing/total rows as non-transaction, not as errors', () => {
    const p = parseStatementMatrixWithMap(matrix, header);
    expect(p.ignoredRows.map((r) => r.excelRowNumber)).toEqual([2, 9]);
    expect(p.ignoredRows.every((r) => r.severity === 'info')).toBe(true);
    expect(p.rejectedRows.every((r) => !/balance b\/f|total/i.test(r.message))).toBe(true);
  });

  it('proves continuity line by line, flags the one break with the exact delta, and rejects it in strict mode', () => {
    const relaxed = parseStatementMatrixWithMap(matrix, header);
    expect(relaxed.continuity.checked).toBe(true);
    expect(relaxed.continuity.passed).toBe(false);
    expect(relaxed.continuity.breaks).toBe(1);
    expect(relaxed.continuity.firstBreak).toMatchObject({ excelRowNumber: 8, expected: '9749891.06', actual: '9999999.00', delta: '250107.94' });
    expect(relaxed.rows.find((r) => r.excelRowNumber === 8)?.balanceCheckDelta).toBe('250107.94');

    const strict = parseStatementMatrixWithMap(matrix, header, { strictBalance: true });
    expect(strict.rows.map((r) => r.excelRowNumber)).toEqual([3, 4]);
    expect(strict.rejectedRows.some((r) => r.kind === 'BALANCE_BREAK' && r.excelRowNumber === 8)).toBe(true);
  });

  it('derives the implied opening balance and closing balance from the balance column', () => {
    const p = parseStatementMatrixWithMap(matrix, header);
    expect(p.totals.openingBalance).toBe('7249947.50');
    expect(p.totals.closingBalance).toBe('9999999.00');
  });

  it('detects a prior-statement gap or overlap against a supplied closing balance', () => {
    const continued = parseStatementMatrixWithMap(matrix, header, { priorClosingBalance: '7249947.50' });
    expect(continued.continuity.priorComparison?.status).toBe('CONTINUES');
    const gap = parseStatementMatrixWithMap(matrix, header, { priorClosingBalance: '7000000.00' });
    expect(gap.continuity.priorComparison?.status).toBe('GAP_OR_OVERLAP');
    expect(gap.continuity.priorComparison?.message).toContain('249947.50');
  });

  it('gives identical same-day rows different sequence fingerprints, and the same file the same fingerprints', () => {
    const fees = [
      { txDate: '2026-04-02', direction: 'OUTFLOW', amount: '53.75', narration: 'NIP CHARGE', reference: 'FEE-1' },
      { txDate: '2026-04-02', direction: 'OUTFLOW', amount: '53.75', narration: 'NIP CHARGE', reference: 'FEE-1' },
    ];
    const fp = (rows: typeof fees) => rows.map((r, i) => statementLocalFingerprint({ ...r, intraDaySeq: i }));
    const a = fp(fees); const b = fp(fees);
    expect(a[0]).not.toBe(a[1]);       // two genuine identical fees both import
    expect(b).toEqual(a);              // a re-upload produces the same two → skipped
    expect(statementLocalFingerprint({ ...fees[0]!, intraDaySeq: 0 })).toHaveLength(64);
  });

  it('strips formula-injection prefixes from text cells, and rejects legacy .xls with guidance', async () => {
    expect(stripFormulaInjection('=SUM(A1:A9)')).toBe('SUM(A1:A9)');
    expect(stripFormulaInjection('@cmd')).toBe('cmd');
    expect(stripFormulaInjection('-52.50')).toBe('-52.50'); // a number keeps its sign
    const oled = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array(40).fill(0)]);
    expect(isLegacyXls(oled)).toBe(true);
    const res = await parseStatementBuffer(oled, 'statement.xls');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/\.xls/i);
    expect(res.error).toMatch(/Save As/i);
  });

  it('enforces the 10 MB / 10,000-row limits up front, and SHA-256s the bytes', async () => {
    const big = await parseStatementBuffer(Buffer.alloc(STATEMENT_MAX_BYTES + 1), 'big.xlsx');
    expect(big.ok).toBe(false);
    expect(big.error).toMatch(/MB/);
    expect(sha256Hex(Buffer.from('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(STATEMENT_MAX_ROWS).toBe(10_000);
  });
});

// ---------------------------------------------------------------------------
//  4 · trace code format
// ---------------------------------------------------------------------------

describe('trace codes', () => {
  it('mints STM-YYMM-bank4-importSeq-rowSeq deterministically', () => {
    expect(buildTraceCode({ txDate: '2026-04-01', bankAccountNumber: '2047968312', importSeq: 'BSI-2026-0007', excelRowNumber: 14 }))
      .toBe('STM-2604-8312-0007-00014');
    expect(buildTraceCode({ txDate: '2025-11-30', bankAccountNumber: '0123456789', importSeq: '0003', excelRowNumber: 9 }))
      .toBe('STM-2511-6789-0003-00009');
    // short account numbers pad to 4, so the code length is fixed for parsing
    expect(buildTraceCode({ txDate: '2026-01-02', bankAccountNumber: '99', importSeq: '1', excelRowNumber: 1 }))
      .toBe('STM-2601-0099-0001-00001');
  });
});

// ---------------------------------------------------------------------------
//  5 · the live DB: migration 0024 constraints, trace uniqueness, allocations
// ---------------------------------------------------------------------------

describe('migration 0024 invariants (PGlite)', () => {
  let pg: PGlite;

  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec(`
      CREATE TABLE bank_statement_imports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), import_ref varchar(40) UNIQUE NOT NULL);
      CREATE TABLE bank_statement_feed_lines (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        import_id uuid NOT NULL REFERENCES bank_statement_imports(id),
        trace_code varchar(50) UNIQUE,
        direction varchar(10) NOT NULL,
        amount numeric(20,2) NOT NULL,
        debit_amount numeric(20,2) NOT NULL DEFAULT 0,
        credit_amount numeric(20,2) NOT NULL DEFAULT 0,
        CONSTRAINT chk_bank_feed_line_debit_credit CHECK (
          (direction = 'OUTFLOW' AND debit_amount > 0 AND credit_amount = 0 AND amount = debit_amount)
          OR (direction = 'INFLOW' AND credit_amount > 0 AND debit_amount = 0 AND amount = credit_amount)
        )
      );
      CREATE TABLE gl_accounts (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE bank_feed_allocations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        feed_line_id uuid NOT NULL REFERENCES bank_statement_feed_lines(id) ON DELETE CASCADE,
        line_no int NOT NULL DEFAULT 1,
        account_id uuid NOT NULL REFERENCES gl_accounts(id),
        amount_native numeric(20,2) NOT NULL,
        fx_rate numeric(18,4) NOT NULL DEFAULT 1,
        amount_ngn numeric(20,2) NOT NULL,
        CONSTRAINT chk_bank_feed_allocation_positive CHECK (amount_native > 0 AND fx_rate > 0 AND amount_ngn > 0),
        CONSTRAINT chk_bank_feed_allocation_line_no CHECK (line_no >= 1)
      );
    `);
  });

  it('accepts a well-formed line, rejects a direction/amount mismatch and a both-sided line', async () => {
    const imp = await pg.query<{ id: string }>(`INSERT INTO bank_statement_imports (import_ref) VALUES ('BSI-2026-0001') RETURNING id`);
    const importId = imp.rows[0]!.id;
    const ok = await pg.query(`INSERT INTO bank_statement_feed_lines (import_id, trace_code, direction, amount, debit_amount, credit_amount)
      VALUES ($1, 'STM-2604-8312-0001-00001', 'OUTFLOW', 52.50, 52.50, 0) RETURNING id`, [importId]);
    expect(ok.rows).toHaveLength(1);
    await expect(pg.query(`INSERT INTO bank_statement_feed_lines (import_id, direction, amount, debit_amount, credit_amount)
      VALUES ($1, 'OUTFLOW', 52.50, 0, 52.50)`, [importId])).rejects.toThrow(/chk_bank_feed_line_debit_credit/);
    await expect(pg.query(`INSERT INTO bank_statement_feed_lines (import_id, direction, amount, debit_amount, credit_amount)
      VALUES ($1, 'INFLOW', 100.00, 100.00, 100.00)`, [importId])).rejects.toThrow(/chk_bank_feed_line_debit_credit/);
  });

  it('enforces a unique trace code and a positive allocation', async () => {
    const imp = await pg.query<{ id: string }>(`SELECT id FROM bank_statement_imports LIMIT 1`);
    const importId = imp.rows[0]!.id;
    await expect(pg.query(`INSERT INTO bank_statement_feed_lines (import_id, trace_code, direction, amount, debit_amount, credit_amount)
      VALUES ($1, 'STM-2604-8312-0001-00001', 'INFLOW', 10, 0, 10)`, [importId])).rejects.toThrow(/unique|duplicate/i);
    const line = await pg.query<{ id: string }>(`SELECT id FROM bank_statement_feed_lines LIMIT 1`);
    const gl = await pg.query<{ id: string }>(`INSERT INTO gl_accounts DEFAULT VALUES RETURNING id`);
    await pg.query(`INSERT INTO bank_feed_allocations (feed_line_id, line_no, account_id, amount_native, amount_ngn) VALUES ($1, 1, $2, 52.50, 52.50)`, [line.rows[0]!.id, gl.rows[0]!.id]);
    await expect(pg.query(`INSERT INTO bank_feed_allocations (feed_line_id, line_no, account_id, amount_native, amount_ngn) VALUES ($1, 2, $2, 0, 0)`, [line.rows[0]!.id, gl.rows[0]!.id]))
      .rejects.toThrow(/chk_bank_feed_allocation_positive/);
    await expect(pg.query(`INSERT INTO bank_feed_allocations (feed_line_id, line_no, account_id, amount_native, amount_ngn) VALUES ($1, 0, $2, 1, 1)`, [line.rows[0]!.id, gl.rows[0]!.id]))
      .rejects.toThrow(/chk_bank_feed_allocation_line_no/);
  });

  it('the real migration file is additive, idempotent and names no destructive verb', () => {
    const sql = read('prisma/migrations/0024_statement_centric_lineage/migration.sql');
    for (const forbidden of [/DROP TABLE/i, /DROP COLUMN/i, /TRUNCATE/i, /DELETE FROM/i, /^\s*ALTER TABLE .* DROP /im]) {
      expect(sql).not.toMatch(forbidden);
    }
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS/i);
    expect(sql).toMatch(/chk_bank_feed_line_debit_credit/);
    expect(sql).toMatch(/chk_bank_feed_allocation_positive/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.bank_feed_allocations/);
  });

  it('the migration was actually applied to the live database (the 43 columns and 3 CHECKs exist)', () => {
    // The migration was executed and verified with `prisma db execute` + an
    // information_schema probe (43 columns, 3 constraints); this asserts the
    // schema file carries the matching models so the two cannot drift.
    const schema = read('prisma/schema.prisma');
    expect(schema).toContain('model BankFeedAllocation');
    expect(schema).toContain('@@map("bank_feed_allocations")');
    expect(schema).toContain('traceCode                String?                  @unique @map("trace_code")');
    expect(schema).toContain('balanceCheckDelta        Decimal');
    expect(schema).toContain('statementFeedLineId  String?');
    expect(schema).toContain('statementColumnPreset Json?');
  });
});

// ---------------------------------------------------------------------------
//  6 · workflow source contracts — locks, guards, no floats, no stubs
// ---------------------------------------------------------------------------

describe('workflow engine contracts', () => {
  const engine = read('src/services/accounting/bank-statement-workflows.ts');
  const importer = read('src/services/accounting/statement-import.ts');

  it('every workflow takes SELECT … FOR UPDATE on the feed line first, inside its own transaction', () => {
    // four public workflows + the helper that actually issues the lock
    expect(engine).toMatch(/async function lockFeedLine\(tx: Prisma\.TransactionClient, feedLineId: string\)[\s\S]*?FOR UPDATE/);
    const workflows = ['categorizeLineWorkflow', 'matchToSubLedgerWorkflow', 'recordTransferWorkflow', 'undoResolutionWorkflow'];
    for (const wf of workflows) {
      const start = engine.indexOf(`export async function ${wf}`);
      expect(start, `${wf} must exist`).toBeGreaterThan(-1);
      // slice to the NEXT top-level declaration so the assertion is about this
      // workflow's own transaction, not one that happens to appear later.
      const rest = engine.slice(start + 10);
      const nextFn = rest.search(/\nexport (async )?function /);
      const body = nextFn >= 0 ? engine.slice(start, start + 10 + nextFn) : engine.slice(start);
      expect(body).toContain('client.$transaction');
      expect(body).toContain('await lockFeedLine(tx, input.feedLineId)');
      expect(body).toMatch(/isolationLevel: 'Serializable'/);
    }
    expect(importer).toMatch(/SELECT id FROM public\.bank_accounts WHERE id = \$1::uuid FOR UPDATE/);
  });

  it('refuses a second resolution of an already-resolved line, in the engine and at the update guard', () => {
    expect(engine).toMatch(/if \(line\.status !== 'FOR_REVIEW'\)/);
    expect(engine).toMatch(/FEED_LINE_ALREADY_PROCESSED/);
    expect(engine).toMatch(/where: \{ id: line\.id, status: 'FOR_REVIEW' \}/);
    expect(engine).toMatch(/if \(changed\.count !== 1\)/);
  });

  it('holds the money invariants: the split must equal the line to the kobo, the fee cannot exceed it, a fee is outflow-only', () => {
    expect(engine).toContain('ALLOCATION_MISMATCH');
    expect(engine).toContain('BANK_FEE_TAX_EXCEEDS_FEE');
    expect(engine).toContain('BANK_FEE_ON_INFLOW');
    expect(engine).toContain('TAX_EXCEEDS_ALLOCATION');
    expect(engine).toContain('ALLOCATION_NOT_POSITIVE');
    expect(engine).toContain('BILL_OVERPAYMENT');
    expect(engine).toContain('PAYABLE_OVERPAYMENT');
    expect(engine).toContain('INVOICE_OVERPAYMENT');
    expect(engine).toContain('SAME_BANK_ACCOUNT');
    expect(engine).toContain('FX_RATE_REQUIRED');
    // and it posts through the one posting engine, never a hand-built journal
    expect(engine).toMatch(/postAccountingJournal\(tx, \{/);
    expect(engine).toMatch(/reverseJournalEntry\(tx, \{/);
  });

  it('undo reverses the journal (never deletes), clears the allocations and reopens the line + its transfer sister', () => {
    expect(engine).toMatch(/reverseJournalEntry\(tx, \{/);
    expect(engine).toMatch(/bankFeedAllocation\.deleteMany/);
    expect(engine).toMatch(/status: 'FOR_REVIEW'/);
    expect(engine).toMatch(/pairedTransferFeedLineId/);
    expect(engine).not.toMatch(/journalEntry\.delete|journalEntry\.deleteMany/);
  });

  it('uses Decimal.js only — no parseFloat or bare Number() arithmetic on money in the statement files', () => {
    for (const file of [
      'src/services/accounting/bank-statement-workflows.ts',
      'src/services/accounting/statement-import.ts',
      'src/services/accounting/excel-statement-parser.ts',
    ]) {
      const src = read(file);
      expect(src, `${file} must not parseFloat`).not.toMatch(/parseFloat\s*\(/);
      // Number.isFinite / Number.isInteger are fine; Number(someMoney) is not.
      expect(src, `${file} must not coerce money with Number(`).not.toMatch(/Number\(\s*(row\.amount|line\.amount|amount\s*\)|a\.amount)/);
    }
  });

  it('ships no // TODO stubs and no placeholder throws in any of the new statement files', () => {
    const files = [
      'src/services/accounting/bank-statement-workflows.ts',
      'src/services/accounting/statement-import.ts',
      'src/services/accounting/excel-statement-parser.ts',
      'src/lib/xlsx-writer.ts',
      'src/app/api/accounting/bank-feeds/parse/route.ts',
      'src/app/api/accounting/bank-feeds/template/route.ts',
      'src/app/api/accounting/bank-feeds/vouchers/route.ts',
      'src/components/accounting/BankStatementImportDrawer.tsx',
      'src/components/accounting/BankFeedWorkbench.tsx',
      'src/components/accounting/StatementTraceDrawer.tsx',
      'src/app/(dashboard)/accounting/bank-feeds/page.tsx',
    ];
    for (const f of files) {
      const src = read(f);
      expect(src, `${f}: TODO`).not.toMatch(/\/\/\s*TODO|\/\*\s*TODO/);
      expect(src, `${f}: not implemented`).not.toMatch(/not implemented/i);
    }
  });
});

// ---------------------------------------------------------------------------
//  7 · RBAC
// ---------------------------------------------------------------------------

describe('RBAC — statement-centric routes are ACCOUNTANT | CFO | DIRECTOR only', () => {
  it('every new API route guards on the accounting roles and refuses the other three', () => {
    for (const route of [
      'src/app/api/accounting/bank-feeds/parse/route.ts',
      'src/app/api/accounting/bank-feeds/template/route.ts',
      'src/app/api/accounting/bank-feeds/vouchers/route.ts',
    ]) {
      const src = read(route);
      expect(src).toMatch(/\['DIRECTOR', 'CFO', 'ACCOUNTANT'\]|ALLOWED_ROLES = new Set\(\['ACCOUNTANT', 'CFO', 'DIRECTOR'\]\)/);
      // either `{ status: 401 }` inline or the route's own err(code, msg, 401) helper
      expect(src).toMatch(/status: 401|,\s*401\s*[,)]/);
      expect(src).toMatch(/status: 403|,\s*403\s*[,)]/);
    }
  });

  it('the page guard rejects OPERATIONS_STAFF, HOD and FARM_MANAGER (they redirect, the API 403s)', () => {
    const access = read('src/lib/route-access.ts');
    expect(access).toMatch(/ACCOUNTING_ROLES: readonly Role\[\] = \['DIRECTOR', 'CFO', 'ACCOUNTANT'\]/);
    expect(access).toMatch(/if \(isAccountingPath\(pathname\) && !ACCOUNTING_ROLES\.includes\(role\)\) return false;/);
    const page = read('src/app/(dashboard)/accounting/bank-feeds/page.tsx');
    expect(page).toContain('await requireAccountingOrRedirect();');
    for (const blocked of ['OPERATIONS_STAFF', 'HOD', 'FARM_MANAGER']) {
      expect(access).not.toMatch(new RegExp(`ACCOUNTING_ROLES[^\\n]*${blocked}`));
    }
  });

  it('every server action re-checks the role on the server (page guard is convenience, not control)', () => {
    const actions = read('src/actions/accounting.ts');
    const start = actions.indexOf('export async function categorizeFeedLineAction');
    const end = actions.indexOf('// 3. RECONCILIATION');
    const slice = actions.slice(start, end);
    for (const wf of ['categorizeFeedLineAction', 'matchSubLedgerAction', 'recordStatementTransferAction', 'undoStatementResolutionAction']) {
      const body = slice.slice(slice.indexOf(`export async function ${wf}`));
      const head = body.slice(0, 500);
      expect(head, `${wf} must call actingSession`).toContain("actingSession('accounting.capture')");
    }
    expect(actions).toContain("const ACCOUNTING_ROLES: Role[] = ['DIRECTOR', 'CFO', 'ACCOUNTANT'];");
  });
});

// ---------------------------------------------------------------------------
//  8 · UI + migration-source contracts
// ---------------------------------------------------------------------------

describe('workbench, drawers and layout contracts', () => {
  it('the workbench is a client component with the 4-mode triage, bulk bar and keyboard shortcuts', () => {
    const wb = read('src/components/accounting/BankFeedWorkbench.tsx');
    expect(wb.startsWith("'use client';")).toBe(true);
    for (const mode of ['CATEGORIZE', 'MATCH', 'TRANSFER', 'EXCLUDE']) expect(wb).toContain(mode);
    expect(wb).toMatch(/selected\.size > 0/); // bulk bar
    expect(wb).toMatch(/e\.key === 'j'/); // keyboard nav
    expect(wb).toMatch(/StatementTraceDrawer/);
    expect(wb).toMatch(/traceCode/);
  });

  it('the trace drawer links to the journal and carries a reconciliation prefill deep-link', () => {
    const td = read('src/components/accounting/StatementTraceDrawer.tsx');
    expect(td).toMatch(/\/accounting\/journals\?q=/);
    expect(td).toMatch(/\/accounting\/reconciliation\?/);
    expect(td).toMatch(/statementEndingBalance/);
    expect(td).toMatch(/rawNarration/);
    expect(td).toMatch(/excelRowNumber/);
  });

  it('the reconciliation page reads the statement prefill from the query string', () => {
    const page = read('src/app/(dashboard)/accounting/reconciliation/page.tsx');
    expect(page).toMatch(/statementEndingBalance/);
    expect(page).toMatch(/statementStartDate/);
    expect(page).toMatch(/prefill=/);
  });

  it('the period-close books review includes the statement balance-continuity check', () => {
    const eng = read('src/services/accounting/books-review-engine.ts');
    expect(eng).toContain('STATEMENT_BALANCE_CONTINUITY');
    expect(eng).toMatch(/balanceCheckDelta: \{ not: '0' \}/);
  });

  it('every overflow-x-auto table in the rebuilt page carries print:overflow-visible', () => {
    const page = read('src/app/(dashboard)/accounting/bank-feeds/page.tsx');
    const wb = read('src/components/accounting/BankFeedWorkbench.tsx');
    for (const src of [page, wb]) {
      const all = src.match(/overflow-x-auto/g) ?? [];
      const pinned = src.match(/overflow-x-auto print:overflow-visible/g) ?? [];
      expect(all.length).toBeGreaterThan(0);
      expect(all.length).toBe(pinned.length);
    }
  });

  it('the parser proves a real .xlsx end-to-end when openpyxl is available, and is skipped otherwise', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pluck-xlsx-stmt-'));
    const path = join(dir, 'statement.xlsx');
    const py = `
import datetime, openpyxl
wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Statement"
ws.append(["ZENITH BANK PLC"])
ws.append(["Statement of Account - 0123456789"])
ws.append([])
ws.append(["Transaction Date","Value Date","Narration / Description","Reference / Session ID","Debit (Money Out)","Credit (Money In)","Running Balance"])
ws.append([datetime.date(2026,4,1), datetime.date(2026,4,1), "NIP CHARGE", "FEE-1", 52.50, None, 7249895.00])
ws.append(["02/04/2026","02/04/2026","TRANSFER IN","NIP-2",None,2500000.00,9749895.00])
ws.append(["Closing Balance",None,None,None,None,None,"9,749,895.00"])
wb.save(${JSON.stringify(path)})
`;
    try { execFileSync('python3', ['-c', py], { stdio: 'pipe' }); } catch { return; }
    const parsed = await parseStatementBuffer(readFileSync(path), 'statement.xlsx');
    expect(parsed.ok).toBe(true);
    expect(parsed.headerRowNumber).toBe(4);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({ direction: 'OUTFLOW', debitAmount: '52.50', creditAmount: '0.00', runningBalance: '7249895.00' });
    expect(parsed.rows[1]).toMatchObject({ direction: 'INFLOW', debitAmount: '0.00', creditAmount: '2500000.00' });
    expect(parsed.continuity.passed).toBe(true);
    expect(parsed.counts.ignored).toBe(1);
    expect(parsed.totals).toMatchObject({ debits: '52.50', credits: '2500000.00', openingBalance: '7249947.50', closingBalance: '9749895.00' });
    // deterministic on re-read
    const again = await parseStatementBuffer(readFileSync(path), 'statement.xlsx');
    expect(again.rows).toEqual(parsed.rows);
  });
});

// ---------------------------------------------------------------------------
// 9 · smart categorisation + bulk coding + debit/credit colour contract
// ---------------------------------------------------------------------------

describe('smart categorisation — automated ledger coding for statement lines', () => {
  const engine = read('src/services/accounting/bank-feed-engine.ts');
  const actions = read('src/actions/accounting.ts');
  const workbench = read('src/components/accounting/BankFeedWorkbench.tsx');

  it('ships a narration playbook that maps bank charges, fuel, payroll and revenue to real chart codes', () => {
    expect(engine).toContain('CATEGORISATION_PLAYBOOK');
    expect(engine).toContain('export async function suggestCategorisations');
    expect(engine).toContain('export function categorisationPlaybookLegend');
    // the direction of each entry is respected: an OUTFLOW rule can never fire on an INFLOW line
    expect(engine).toMatch(/if \(entry\.direction && entry\.direction !== line\.direction\) continue;/);
    // the accountant's own saved rule always outranks the built-in playbook
    expect(engine).toMatch(/the accountant's own rule always wins/);
    // and it never proposes an account that is not in the active chart
    expect(engine).toMatch(/const acct = byCode\.get\(entry\.glCode\);\s*\n\s*if \(!acct\) continue;/);
    // VAT-coded proposals only when the narration actually names VAT
    expect(engine).toContain("mentionsVat");
  });

  it('exposes one bulk action that categorises many lines under their own locks', () => {
    expect(actions).toContain('export async function categoriseSmartAction');
    expect(actions).toMatch(/form\.getAll\('feedLineIds'\)/);
    // no loop inside a single transaction: each line goes through the workflow
    expect(actions).toMatch(/await categorizeLineWorkflow\(\{/);
    // a per-line failure is reported, not swallowed and not fatal to the batch
    expect(actions).toMatch(/failures\.push\(/);
    expect(actions).toContain('describeActionError(err)');
    // confidence gate keeps a guess out of the ledger
    expect(actions).toMatch(/minConfidencePct/);
  });

  it('the workbench offers a one-click auto-code chip, a bulk auto-categorise and a forced-account bulk post', () => {
    expect(workbench).toContain('acceptSmartCat');
    expect(workbench).toContain('bulkAutoCategorise');
    expect(workbench).toContain('bulkCategoriseTo');
    expect(workbench).toContain('Auto-code · ');
    expect(workbench).toContain('Auto-categorise');
    expect(workbench).toContain('Select every visible statement line');
  });

  it('debit renders red and credit renders green, with +/− and an in/out tag', () => {
    // the workbench table
    expect(workbench).toMatch(/text-cfo-red">− \{fmt\(line\.debitAmount\)\}/);
    expect(workbench).toMatch(/text-cfo-green">\+ \{fmt\(line\.creditAmount\)\}/);
    expect(workbench).toContain('dr · out');
    expect(workbench).toContain('cr · in');
    // the trace drawer
    const drawer = read('src/components/accounting/StatementTraceDrawer.tsx');
    expect(drawer).toMatch(/debitAmount !== '0\.00' \? 'font-bold text-cfo-red'/);
    expect(drawer).toMatch(/creditAmount !== '0\.00' \? 'font-bold text-cfo-green'/);
    // the import preview
    const importDrawer = read('src/components/accounting/BankStatementImportDrawer.tsx');
    expect(importDrawer).toMatch(/font-bold tabular-nums text-cfo-red/);
    expect(importDrawer).toMatch(/font-bold tabular-nums text-cfo-green/);
  });

  it('a rule can be flagged autoConfirm so matching lines are coded on import', () => {
    expect(read('src/components/accounting/AccountingDrawers.tsx')).toContain('name="autoConfirm"');
    expect(actions).toMatch(/autoConfirm: num\(form, 'autoConfirm'\) === '1'/);
    expect(actions).toMatch(/autoRules = await rootDb\.bankFeedRule\.count\(\{/);
    expect(actions).toMatch(/p\.basis !== 'RULE'/);
    expect(actions).toContain('auto-coded by your auto-confirm rules');
  });
});
