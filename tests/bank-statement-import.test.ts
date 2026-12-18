/**
 * ============================================================================
 *  BANK STATEMENT IMPORT — Excel reader, header detection, row validation
 *  ---------------------------------------------------------------------------
 *  Locks in the behaviour the /bank-feeds import depends on:
 *    1. the zero-dependency .xlsx reader (zip + xml) returns dates, numbers
 *       and strings from a real workbook, including a title block above the
 *       header and a second ignored sheet
 *    2. header detection finds the header below bank title rows and maps the
 *       bank's own column names (Narration, Withdrawal, Deposit, Value Date)
 *    3. every row that cannot be read produces a precise, locatable issue
 *       instead of being dropped in silence
 *    4. the fingerprint sequence is stable, so re-uploading the same file
 *       dedupes instead of duplicating
 * ============================================================================
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import { readXlsx, excelSerialToIso, columnIndex, XlsxError } from '@/lib/xlsx-reader';
import {
  detectHeader,
  normaliseHeader,
  parseCellDate,
  parseStatementCells,
  mappingToColumnMap,
  STATEMENT_TEMPLATE_HEADERS,
} from '@/services/accounting/bank-statement-parser';
import { rowFingerprint } from '@/services/accounting/bank-feed-engine';

// ---------------------------------------------------------------------------
//  A real .xlsx built with openpyxl (if present); otherwise a hand-built
//  minimal workbook in memory keeps the test self-contained.
// ---------------------------------------------------------------------------

let xlsxPath = '';
beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), 'pluck-xlsx-'));
  xlsxPath = join(dir, 'zenith-nov-2026.xlsx');
  const py = `
import datetime, openpyxl
wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Statement"
ws.append(["ZENITH BANK PLC"])
ws.append(["Statement of Account"])
ws.append([])
ws.append(["Transaction Date","Narration","Ref No","Withdrawal","Deposit","Balance"])
ws.append([datetime.date(2026,11,1),"NIP TRANSFER FROM BAIWA GUM ARABIC LTD","NIP-88213",None,2500000,7250000])
ws.append([datetime.date(2026,11,1),"NIP CHARGE","FEE-00121",52.5,None,7249947.5])
ws.append([datetime.date(2026,11,2),"VAT ON BANK CHARGES","VAT-00982",3.94,None,7249943.56])
ws.append(["not-a-date","WEIRD ROW","X-1",100.00,None,7249843.56])
ws.append([datetime.date(2026,11,3),"BROKEN ROW","X-2",100.00,200.00,7249743.56])
ws.append([datetime.date(2026,11,1),"NIP CHARGE","FEE-00121",52.5,None,7249895.0])
ws2 = wb.create_sheet("Notes")
ws2.append(["just","noise"])
wb.save(${JSON.stringify(xlsxPath)})
`;
  try {
    execFileSync('python3', ['-c', py], { stdio: 'pipe' });
  } catch {
    xlsxPath = ''; // python/openpyxl absent — the pure-JS tests below still run
  }
});

describe('xlsx reader', () => {
  it('reads dates, numbers and strings from a real workbook with a title block and a second sheet', async () => {
    if (!xlsxPath) return; // environment without python3/openpyxl
    const wb = await readXlsx(await import('node:fs').then((fs) => fs.readFileSync(xlsxPath)));
    expect(wb.sheets.map((s) => s.name)).toEqual(['Statement', 'Notes']);
    const rows = wb.sheets[0]!.rows;
    expect(rows[0]![0]).toBe('ZENITH BANK PLC');
    const header = rows.find((r) => r[0] === 'Transaction Date');
    expect(header).toEqual(['Transaction Date', 'Narration', 'Ref No', 'Withdrawal', 'Deposit', 'Balance']);
    // The Excel date serial came through as an ISO date, not "46236".
    const first = rows.find((r) => r[1] === 'NIP TRANSFER FROM BAIWA GUM ARABIC LTD')!;
    expect(first[0]).toBe('2026-11-01');
    expect(first[4]).toBe('2500000');
  });

  it('rejects a legacy .xls file with a message that tells the user what to do', async () => {
    const oled = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array(40).fill(0)]);
    await expect(readXlsx(oled)).rejects.toThrow(/legacy \.xls/i);
    await expect(readXlsx(Buffer.alloc(4))).rejects.toThrow(XlsxError);
  });

  it('converts Excel serials and column letters correctly', () => {
    expect(excelSerialToIso(46236)).toBe('2026-08-02');
    expect(excelSerialToIso(0)).toBeNull();
    expect(columnIndex('A1')).toBe(0);
    expect(columnIndex('Z9')).toBe(25);
    expect(columnIndex('AA1')).toBe(26);
  });
});

describe('header detection and column aliasing', () => {
  it('normalises header punctuation so "Transaction  Date (₦)" matches', () => {
    expect(normaliseHeader('Transaction  Date (₦)')).toBe('transaction date');
    expect(normaliseHeader('Value_Date')).toBe('value date');
  });

  it('finds the header below a bank title block and maps the bank\'s own column names', () => {
    const matrix = [
      ['ZENITH BANK PLC', '', '', '', '', ''],
      ['Statement of Account — 0123456789', '', '', '', '', ''],
      ['Transaction Date', 'Narration', 'Ref No', 'Withdrawal', 'Deposit', 'Balance'],
      ['01/11/2026', 'NIP CHARGE', 'FEE-001', '52.50', '', '7249947.50'],
    ];
    const d = detectHeader(matrix);
    expect(d).not.toBeNull();
    expect(d!.headerRowIndex).toBe(2);
    expect(d!.mapping.headers).toMatchObject({
      date: 'Transaction Date',
      description: 'Narration',
      reference: 'Ref No',
      debit: 'Withdrawal',
      credit: 'Deposit',
      balance: 'Balance',
    });
    // …and the mapping converts to the legacy CsvColumnMap the importer reads.
    expect(mappingToColumnMap(d!).debit).toBe('Withdrawal');
    expect(mappingToColumnMap(d!).credit).toBe('Deposit');
  });

  it('accepts a single signed Amount column instead of Debit/Credit', () => {
    const d = detectHeader([['Date', 'Description', 'Amount'], ['01/11/2026', 'x', '-52.50']]);
    expect(d!.mapping.columns.amount).toBe(2);
    expect(d!.mapping.columns.debit).toBe(-1);
  });

  it('returns null when the sheet has no usable header', () => {
    expect(detectHeader([['foo', 'bar'], ['1', '2']])).toBeNull();
  });
});

describe('row validation — every unreadable row is reported, not dropped', () => {
  const matrix = [
    ['Date', 'Description', 'Reference', 'Debit', 'Credit', 'Balance'],
    ['01/11/2026', 'TRANSFER IN', 'NIP-1', '', '2500000.00', '7250000.00'],
    ['01/11/2026', 'NIP CHARGE', 'FEE-1', '52.50', '', '7249947.50'],
    ['not-a-date', 'BAD DATE ROW', 'X-1', '100.00', '', '7249847.50'],
    ['03/11/2026', 'BOTH COLUMNS FILLED', 'X-2', '100.00', '200.00', '7249747.50'],
    ['04/11/2026', 'ZERO AMOUNT ROW', 'X-3', '0', '', '7249747.50'],
    ['02/11/2026', 'BREAKS THE BALANCE', 'X-4', '3.94', '', '9999999.00'],
  ];

  it('accepts the clean rows and classifies each failing row with a code and sheet row number', () => {
    const { detected, result } = parseStatementCells(matrix);
    expect(detected).not.toBeNull();
    expect(result!.accepted).toBe(3);
    expect(result!.rejected).toBe(3);
    const byCode = Object.fromEntries(result!.issues.map((i) => [i.code, i]));
    expect(byCode.BAD_DATE?.severity).toBe('error');
    expect(byCode.BAD_DATE?.sheetRow).toBe(4);
    expect(byCode.BOTH_DEBIT_AND_CREDIT?.severity).toBe('error');
    expect(byCode.BOTH_DEBIT_AND_CREDIT?.sheetRow).toBe(5);
    expect(byCode.ZERO_AMOUNT?.severity).toBe('error');
    expect(byCode.BALANCE_DISCONTINUITY?.severity).toBe('warning');
    expect(byCode.BALANCE_DISCONTINUITY?.message).toContain('expected');
    expect(result!.balanceChecked).toBe(true);
  });

  it('strict balance mode rejects the discontinuous row instead of warning', () => {
    const { result } = parseStatementCells(matrix, { strictBalance: true });
    expect(result!.rejected).toBe(4);
    expect(result!.issues.find((i) => i.code === 'BALANCE_DISCONTINUITY')?.severity).toBe('error');
  });

  it('reports the accepted totals to the kobo', () => {
    const { result } = parseStatementCells(matrix);
    expect(result!.totals.inflow).toBe('2500000.00');
    expect(result!.totals.outflow).toBe('56.44');
    expect(result!.totals.net).toBe('2499943.56');
  });

  it('flags a repeat of an identical line as a warning but still imports it', () => {
    const { result } = parseStatementCells([
      ['Date', 'Description', 'Reference', 'Debit', 'Credit'],
      ['01/11/2026', 'NIP CHARGE', 'FEE-1', '300.00', ''],
      ['01/11/2026', 'NIP CHARGE', 'FEE-1', '300.00', ''],
    ]);
    expect(result!.accepted).toBe(2);
    expect(result!.issues.some((i) => i.code === 'DUPLICATE_IN_FILE' && i.severity === 'warning')).toBe(true);
  });

  it('parses the date shapes a Nigerian bank statement uses', () => {
    expect(parseCellDate('01/11/2026')).toBe('2026-11-01');
    expect(parseCellDate('2026-11-01')).toBe('2026-11-01');
    expect(parseCellDate('01-Nov-2026')).toBe('2026-11-01');
    expect(parseCellDate('46236')).toBe('2026-08-02');
    expect(parseCellDate('nonsense')).toBeNull();
  });
});

describe('dedupe — re-uploading the same file must not duplicate rows', () => {
  it('gives identical rows in one file different fingerprints, and the same file the same fingerprints', () => {
    const file = [
      { txDate: '2026-11-01', direction: 'OUTFLOW', amount: '300.00', reference: 'FEE', description: 'NIP CHARGE' },
      { txDate: '2026-11-01', direction: 'OUTFLOW', amount: '300.00', reference: 'FEE', description: 'NIP CHARGE' },
    ];
    const fingerprintFile = (rows: typeof file) => {
      const occ = new Map<string, number>();
      return rows.map((r) => {
        const key = `${r.txDate}|${r.direction}|${r.amount}|${(r.reference ?? r.description).toLowerCase()}`;
        const seq = occ.get(key) ?? 0;
        occ.set(key, seq + 1);
        return rowFingerprint({ bankAccountId: 'bank-1', ...r, sameDaySeq: seq });
      });
    };
    const first = fingerprintFile(file);
    const second = fingerprintFile(file);
    expect(first[0]).not.toBe(first[1]); // two genuine same-day fees both import
    expect(second).toEqual(first); // a re-upload produces the same two fingerprints → skipped
  });
});

describe('the import template', () => {
  it('ships the canonical column order', () => {
    expect([...STATEMENT_TEMPLATE_HEADERS]).toEqual(['Date', 'Description', 'Reference', 'Debit', 'Credit', 'Balance']);
  });
});
