import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  BYPRODUCT_KEYS, BYPRODUCT_LABELS, wasteBreakdown, mtString,
} from '@/lib/milling-mass-balance';
import {
  hubGroupId, hubGroupsFor, filterHubDocuments, filterHubRecords, defaultActiveType,
  type HubDocument,
} from '@/lib/documents/hub';
import { DOC_DEFINITIONS } from '@/lib/documents/registry';
import { modelFromPayload } from '@/lib/pdf/reports';
import { Decimal } from '@/lib/money';
import type { DocumentPayload } from '@/lib/documents/loaders';
import { NAV_SECTIONS } from '@/lib/nav';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

const row = (over: Partial<Record<string, string>> = {}) => ({
  rawUsedKg: '1000',
  cleanOutputKg: '700',
  unseenLossKg: '100',
  redGumKg: '100', dangerKg: '50', stoneGumKg: '50', tsakiKg: '0',
  dustKg: '0', grade3Kg: '0', powderKg: '0', grade2SpecialKg: '0',
  ...over,
});

/**
 * ============================================================================
 *  DAILY CLEANING WASTE BREAKDOWN + THE DOCUMENTS STUDIO
 *  ---------------------------------------------------------------------------
 *  Two requests shipped together:
 *   1. the Daily Cleaning document must show where the waste came from, grade
 *      by grade, with weights and shares — not one "By-products" total;
 *   2. the /documents page must be a fast, simple picker rather than a wall of
 *      every document × every record.
 *
 *  Both are pinned by behaviour: the arithmetic of the breakdown, the shape it
 *  takes in the payload → PDF model, and the search/group behaviour of the hub.
 * ============================================================================
 */

describe('waste breakdown — where the raw went', () => {
  it('labels all eight by-product grades in sheet order, unseen loss excluded', () => {
    expect(Object.keys(BYPRODUCT_LABELS)).toEqual([...BYPRODUCT_KEYS]);
    expect(BYPRODUCT_LABELS.redGumKg).toBe('Red gum');
    expect(BYPRODUCT_LABELS.grade2SpecialKg).toBe('Grade 2 Special');
    expect(Object.keys(BYPRODUCT_LABELS)).not.toContain('unseenLossKg');
  });

  it('lists every grade — zeros included — so a grade never silently disappears', () => {
    const b = wasteBreakdown([row({ dustKg: '0', powderKg: '0' })]);
    expect(b.rows).toHaveLength(8);
    expect(b.rows.map((r) => r.key)).toEqual([...BYPRODUCT_KEYS]);
    expect(b.nonZeroRows.map((r) => r.key)).toEqual(['redGumKg', 'dangerKg', 'stoneGumKg']);
    expect(b.rows.find((r) => r.key === 'dustKg')!.kg.toString()).toBe('0');
  });

  it('computes each grade share of the waste total and of raw used', () => {
    // waste total = 100 + 50 + 50 = 200 on 1,000 kg raw
    const b = wasteBreakdown([row()]);
    expect(b.byProductKg.toString()).toBe('200');
    const red = b.rows.find((r) => r.key === 'redGumKg')!;
    expect(red.sharePct).toBe('50.00%'); // 100 / 200
    expect(red.rawPct).toBe('10.00%');   // 100 / 1000
    const danger = b.rows.find((r) => r.key === 'dangerKg')!;
    expect(danger.sharePct).toBe('25.00%');
    expect(danger.rawPct).toBe('5.00%');
  });

  it('the grade shares of waste add to exactly 100 % when anything was generated', () => {
    const b = wasteBreakdown([row(), row({ rawUsedKg: '500', cleanOutputKg: '400', redGumKg: '30', dangerKg: '0', stoneGumKg: '10', tsakiKg: '20', unseenLossKg: '40' })]);
    const total = b.rows.reduce((sum, r) => sum.plus(new Decimal(r.sharePct.replace('%', ''))), new Decimal(0));
    expect(total.toDecimalPlaces(2).toString()).toBe('100');
  });

  it('reports the largest grade as the dominant one', () => {
    const b = wasteBreakdown([row({ redGumKg: '10', stoneGumKg: '80' })]);
    expect(b.dominant?.key).toBe('stoneGumKg');
    expect(b.dominant?.label).toBe('Stone gum');
  });

  it('keeps unseen loss OUT of the waste total and signed when outputs exceed raw', () => {
    // raw 1,000 − clean 900 − waste 200 = −100 unseen
    const b = wasteBreakdown([row({ cleanOutputKg: '900', unseenLossKg: '-100' })]);
    expect(b.byProductKg.toString()).toBe('200');
    expect(b.unseenKg.toString()).toBe('-100');
    expect(b.unseenPct).toBe('-10.00%');
    expect(b.rows.some((r) => r.label.toLowerCase().includes('unseen'))).toBe(false);
  });

  it('handles a day with no waste and no raw without dividing by zero', () => {
    const b = wasteBreakdown([row({ rawUsedKg: '0', cleanOutputKg: '0', unseenLossKg: '0', redGumKg: '0', dangerKg: '0', stoneGumKg: '0' })]);
    expect(b.empty).toBe(true);
    expect(b.dominant).toBeNull();
    expect(b.rows.every((r) => r.sharePct === '—' && r.rawPct === '—')).toBe(true);
  });

  it('prints tonnes to two decimals', () => {
    expect(mtString(new Decimal(260))).toBe('0.26 MT');
    expect(mtString(new Decimal(12500))).toBe('12.50 MT');
    expect(mtString(new Decimal(-40))).toBe('-0.04 MT');
  });

  it('the row weights always sum to the waste total', () => {
    const b = wasteBreakdown([row(), row({ rawUsedKg: '333.333', redGumKg: '12.111', dustKg: '0.999' })]);
    expect(b.sumsToTotal).toBe(true);
    expect(b.sumOfRowsKg.eq(b.byProductKg)).toBe(true);
  });

  it('agrees with the mass-balance identity: raw = clean + waste + unseen', () => {
    const rows = [row(), row({ rawUsedKg: '500', cleanOutputKg: '400', redGumKg: '30', dangerKg: '0', stoneGumKg: '10', tsakiKg: '20', unseenLossKg: '40' })];
    const b = wasteBreakdown(rows);
    const raw = rows.reduce((s, r) => s.plus(r.rawUsedKg), new Decimal(0));
    const clean = rows.reduce((s, r) => s.plus(r.cleanOutputKg), new Decimal(0));
    expect(clean.plus(b.byProductKg).plus(b.unseenKg).eq(raw)).toBe(true);
  });
});

describe('the Daily Cleaning document carries the breakdown', () => {
  const loader = read('src/lib/documents/loaders.ts');

  it('the daily-log loader calls the shared breakdown rather than re-adding columns', () => {
    expect(loader).toMatch(/import \{ wasteBreakdown \} from '@\/lib\/milling-mass-balance'/);
    const start = loader.indexOf("case 'daily-log': {");
    const end = loader.indexOf("case 'supplier-ledger': {");
    const body = loader.slice(start, end);
    expect(body).toMatch(/wasteBreakdown\(/);
    // The old hand-rolled wasteKeys list is gone — one definition of waste.
    expect(body).not.toMatch(/wasteKeys/);
    // All eight grades are selected, not just the seven that used to be summed.
    for (const key of ['redGumKg', 'dangerKg', 'stoneGumKg', 'tsakiKg', 'dustKg', 'grade3Kg', 'powderKg', 'grade2SpecialKg']) {
      expect(body, key).toContain(`${key}: true`);
    }
  });

  it('the loader emits an extra table titled for the grade breakdown with all 8 grades + total + unseen', () => {
    const start = loader.indexOf("case 'daily-log': {");
    const end = loader.indexOf("case 'supplier-ledger': {");
    const body = loader.slice(start, end);
    expect(body).toMatch(/extraTables: \[/);
    expect(body).toMatch(/Waste generated by grade/);
    expect(body).toMatch(/Total waste \(8 grades\)/);
    expect(body).toMatch(/Unseen loss \(balancing, not a waste grade\)/);
    expect(body).toMatch(/breakdown\.rows\.map/);
  });

  it('the payload type, the PDF model and the on-screen sheet all carry extra tables', () => {
    expect(loader).toMatch(/extraTables\?: DocTableBlock\[\]/);
    expect(read('src/lib/pdf/reports.ts')).toMatch(/extraTables\?:/);
    expect(read('src/lib/pdf/reports.ts')).toMatch(/extraTables: payload\.extraTables/);
    expect(read('src/lib/pdf/internal-report.tsx')).toMatch(/report\.extraTables\?\.map/);
    expect(read('src/components/documents/DocumentView.tsx')).toMatch(/payload\.extraTables\?\.map/);
  });

  it('an extra table reaches the PDF model with its caption and numeric flags', () => {
    const payload = {
      title: 'Daily production log', reference: '16/12/2026',
      meta: [{ label: 'Date', value: '16/12/2026' }], sections: [],
      source: 'daily_cleaning_logs',
      extraTables: [{
        title: 'Waste generated by grade — all eight by-product grades',
        columns: [
          { key: 'grade', header: 'Waste grade' },
          { key: 'kg', header: 'Weight kg', num: true },
        ],
        rows: [{ grade: 'Red gum', kg: '130.000 kg' }],
      }],
    } as unknown as DocumentPayload;
    const model = modelFromPayload(payload);
    expect(model.extraTables).toHaveLength(1);
    expect(model.extraTables![0]!.title).toBe('Waste generated by grade — all eight by-product grades');
    expect(model.extraTables![0]!.columns).toEqual([
      { key: 'grade', header: 'Waste grade', num: false },
      { key: 'kg', header: 'Weight kg', num: true },
    ]);
  });

  it('documents without extra tables are unchanged (the optional block stays absent)', () => {
    const model = modelFromPayload({
      title: 'Goods received note', reference: 'GRN-1',
      meta: [{ label: 'Date', value: '01 Apr 2026' }], sections: [],
      source: 'stock_purchases',
    } as unknown as DocumentPayload);
    expect(model.extraTables).toBeUndefined();
  });
});

describe('documents hub model', () => {
  const doc = (over: Partial<HubDocument> & { type: HubDocument['type']; group: string }): HubDocument => ({
    label: 'Document', blurb: 'A blurb long enough to pass', groupId: hubGroupId(over.group),
    records: [], total: 0, ...over,
  });

  const docs: HubDocument[] = [
    doc({ type: 'po-invoice', label: 'Commercial invoice', blurb: 'PO value, freight, buyer and receiving bank', group: 'Purchase orders', records: [
      { id: 'po-1', label: 'PO-26-12897', hint: 'Musaddiq Talle · 12/12/2026 · APPROVED' },
      { id: 'po-2', label: 'PO-26-12700', hint: 'Acme Ltd · 01/12/2026 · DRAFT' },
    ] }),
    doc({ type: 'waybill', label: 'Waybill', blurb: 'Carrier copy with driver, agent and receiver signature blocks', group: 'Logistics', records: [
      { id: 'wb-1', label: 'WB-0001', hint: 'TRK-001 · 15/12/2026 · DISPATCHED' },
    ] }),
    doc({ type: 'daily-log', label: 'Daily production log', blurb: 'One day of cleaning logs with the full RAW → CLEAN mass balance', group: 'Production', records: [
      { id: '2026-12-15', label: '2026-12-15', hint: 'Daily mass balance' },
    ] }),
  ];

  it('group ids match the sidebar anchors exactly', () => {
    expect(hubGroupId('Purchase orders')).toBe('purchase-orders');
    expect(hubGroupId('Logistics')).toBe('logistics');
    expect(hubGroupId('Production')).toBe('production');
    expect(hubGroupId('Ledgers & reports')).toBe('ledgers-reports');
    expect(hubGroupId('Poultry farm')).toBe('poultry-farm');
  });

  it('every #anchor the sidebar links to resolves to a real document group', () => {
    const anchors = NAV_SECTIONS
      .flatMap((section) => section.items)
      .map((item) => item.href)
      .filter((href) => href.startsWith('/documents#'))
      .map((href) => href.split('#')[1]!);
    expect(anchors.length).toBeGreaterThan(0);
    const known = new Set(DOC_DEFINITIONS.map((definition) => hubGroupId(definition.group)));
    for (const anchor of anchors) expect(known.has(anchor), anchor).toBe(true);
  });

  it('counts document types per group in first-seen order', () => {
    const groups = hubGroupsFor(docs);
    expect(groups).toEqual([
      { id: 'purchase-orders', label: 'Purchase orders', count: 1 },
      { id: 'logistics', label: 'Logistics', count: 1 },
      { id: 'production', label: 'Production', count: 1 },
    ]);
  });

  it('filters by group and by free text across label, blurb and records', () => {
    expect(filterHubDocuments(docs, { group: 'logistics' }).map((d) => d.type)).toEqual(['waybill']);
    expect(filterHubDocuments(docs, { query: 'invoice' }).map((d) => d.type)).toEqual(['po-invoice']);
    // A PO number typed into the hub search finds the document that carries it.
    expect(filterHubDocuments(docs, { query: 'po-26-12897' }).map((d) => d.type)).toEqual(['po-invoice']);
    expect(filterHubDocuments(docs, { query: 'mass balance' }).map((d) => d.type)).toEqual(['daily-log']);
    expect(filterHubDocuments(docs, { query: 'nothing-here' })).toEqual([]);
    expect(filterHubDocuments(docs, {})).toHaveLength(3);
  });

  it('the hub search applies to records only when it did not match the document itself', () => {
    const waybill = docs[1]!;
    // "waybill" matched the document label, so every record stays visible.
    expect(filterHubRecords(waybill, { query: 'waybill' })).toHaveLength(1);
    // A reference narrows the record list.
    expect(filterHubRecords(waybill, { query: 'wb-0001' })).toHaveLength(1);
    expect(filterHubRecords(waybill, { query: 'wb-9999' })).toHaveLength(0);
    // The per-document filter box is independent of the hub search.
    expect(filterHubRecords(waybill, { recordQuery: 'trk-001' })).toHaveLength(1);
    expect(filterHubRecords(waybill, { recordQuery: 'nope' })).toHaveLength(0);
  });

  it('opens the first document that actually has records', () => {
    expect(defaultActiveType(docs)).toBe('po-invoice');
    const emptyFirst = [{ ...docs[0]!, records: [], total: 0 }, docs[1]!];
    expect(defaultActiveType(emptyFirst)).toBe('waybill');
    expect(defaultActiveType([])).toBeNull();
  });
});

describe('the documents page is a studio, not a wall of links', () => {
  const page = read('src/app/(dashboard)/documents/page.tsx');

  it('renders the client hub with server-loaded records', () => {
    expect(page).toMatch(/import DocumentsHub from '@\/components\/documents\/DocumentsHub'/);
    expect(page).toMatch(/<DocumentsHub documents=\{hubDocuments\}/);
    expect(read('src/components/documents/DocumentsHub.tsx')).toMatch(/^'use client';/);
  });

  it('no longer renders every document × every record as flat sections', () => {
    expect(page).not.toMatch(/groups\.map\(/);
    expect(page).not.toMatch(/<Section title=\{group\}/);
    // The old page mapped each option straight to a link list; the hub owns links now.
    expect(page).not.toMatch(/optionsFor/);
  });

  it('is reachable by any signed-in user and only loads the records the role can see', () => {
    expect(page).toMatch(/requireUserOrRedirect/);
    expect(page).not.toMatch(/requirePermissionOrRedirect\('po\.read'\)/);
    expect(page).toMatch(/sessionCan\(session, definition\.permission\)/);
    expect(page).toMatch(/canLoad\('po'\)/);
  });

  it('the sidebar entry is gated on the broadest document permission, with a Production anchor', () => {
    const nav = read('src/lib/nav.ts');
    expect(nav).toMatch(/\{ label: 'Shareable Documents', href: '\/documents', icon: 'documents', permission: 'stock\.read' \}/);
    expect(nav).toMatch(/href: '\/documents#production'/);
  });

  it('the hub is fast: instant client filters, prefetched links, a mobile back control and keyboard shortcuts', () => {
    const hub = read('src/components/documents/DocumentsHub.tsx');
    expect(hub).toMatch(/useMemo/);
    expect(hub).toMatch(/<Link/);
    expect(hub).toMatch(/href=\{`\/documents\/\$\{activeDoc\.type\}/);
    expect(hub).toMatch(/aria-pressed/);
    expect(hub).toMatch(/window\.addEventListener\('hashchange'/);
    expect(hub).toMatch(/All documents/); // mobile back control
    expect(hub).toMatch(/aria-live="polite"/);
    // No network call on a keystroke: the hub never fetches.
    expect(hub).not.toMatch(/fetch\(/);
  });
});
