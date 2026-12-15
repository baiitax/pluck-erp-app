import { describe, expect, it } from 'vitest';

import { parseSeason, parseYear, resolvePeriod, seasonBoundsOf, seasonLabel, seasonYearOf, yearOptions } from '@/lib/period';

// ---------------------------------------------------------------------------
//  The trading season runs 1 November → 31 October, and it is the default view.
// ---------------------------------------------------------------------------

const iso = (d: Date) => d.toISOString().slice(0, 10);

describe('MAIN_SEASON is 1 Nov → 31 Oct', () => {
  it('season 2026 opens 1 Nov 2025 and closes 31 Oct 2026', () => {
    const p = resolvePeriod('MAIN_SEASON', 2026, new Date('2026-03-10T00:00:00Z'));
    expect(iso(p.start)).toBe('2025-11-01');
    expect(iso(p.lastDay)).toBe('2026-10-31');
    // `end` is exclusive and must be the day after the last day.
    expect(iso(p.end)).toBe('2026-11-01');
    expect(p.label).toBe('Main Season 2025/26');
  });

  it('spans twelve months, not the old eight-month window', () => {
    const p = resolvePeriod('MAIN_SEASON', 2026, new Date('2026-03-10T00:00:00Z'));
    const days = (p.end.getTime() - p.start.getTime()) / 86_400_000;
    expect(days).toBe(365);
  });

  it('a December reporting date is clamped to the season that closed in October', () => {
    // Season 2026 ended 31 Oct 2026, so a 15 Dec 2026 "today" cannot sit inside it.
    const p = resolvePeriod('MAIN_SEASON', 2026, new Date('2026-12-15T00:00:00Z'));
    expect(iso(p.reportingDate)).toBe('2026-10-31');
  });

  it('a date inside the season reports as itself', () => {
    const p = resolvePeriod('MAIN_SEASON', 2026, new Date('2026-07-21T00:00:00Z'));
    expect(iso(p.reportingDate)).toBe('2026-07-21');
  });
});

describe('season defaults', () => {
  it('an absent season resolves to MAIN_SEASON', () => {
    expect(parseSeason(undefined)).toBe('MAIN_SEASON');
    expect(parseSeason('')).toBe('MAIN_SEASON');
    expect(parseSeason('nonsense')).toBe('MAIN_SEASON');
  });

  it('an explicit season is honoured, including the old ones', () => {
    expect(parseSeason('FULL_YEAR')).toBe('FULL_YEAR');
    expect(parseSeason('OFF_SEASON')).toBe('OFF_SEASON');
  });

  it('an absent year resolves to this calendar year, which is the season that just closed', () => {
    expect(parseYear(undefined, 2026)).toBe(2026);
    expect(parseYear('not-a-year', 2026)).toBe(2026);
  });

  it('the selector offers the running season, which closes next year', () => {
    expect(yearOptions(2026, 2023)).toContain(2027);
    expect(yearOptions(2026, 2023)).toContain(2023);
    expect(yearOptions(2026, 2023)).not.toContain(2028);
  });
});

describe('OFF_SEASON and FULL_YEAR are unchanged', () => {
  it('OFF_SEASON is 1 Jul → 31 Oct', () => {
    const p = resolvePeriod('OFF_SEASON', 2026, new Date('2026-08-01T00:00:00Z'));
    expect(iso(p.start)).toBe('2026-07-01');
    expect(iso(p.lastDay)).toBe('2026-10-31');
  });

  it('FULL_YEAR is 1 Jan → 31 Dec', () => {
    const p = resolvePeriod('FULL_YEAR', 2026, new Date('2026-08-01T00:00:00Z'));
    expect(iso(p.start)).toBe('2026-01-01');
    expect(iso(p.lastDay)).toBe('2026-12-31');
  });
});

// ---------------------------------------------------------------------------
//  Which season a single day belongs to — the question the opening-stock page
//  asks of every entry date, so a baseline can never land in the wrong season.
// ---------------------------------------------------------------------------

describe('seasonYearOf maps a day to the season that closes it', () => {
  it('1 November opens the season that closes the NEXT October', () => {
    expect(seasonYearOf(new Date('2026-11-01T00:00:00Z'))).toBe(2027);
    expect(seasonYearOf(new Date('2026-12-15T00:00:00Z'))).toBe(2027);
  });

  it('31 October still belongs to the season closing that same day', () => {
    expect(seasonYearOf(new Date('2026-10-31T00:00:00Z'))).toBe(2026);
    expect(seasonYearOf(new Date('2025-11-01T00:00:00Z'))).toBe(2026);
    expect(seasonYearOf(new Date('2026-03-10T00:00:00Z'))).toBe(2026);
  });

  it('seasonBoundsOf brackets the season inclusively', () => {
    const { start, end } = seasonBoundsOf(2027);
    expect(iso(start)).toBe('2026-11-01');
    expect(iso(end)).toBe('2027-10-31');
  });

  it('seasonLabel names the season and its window', () => {
    expect(seasonLabel(2027)).toBe('Season 2027 · 01/11/2026 → 31/10/2027');
  });
});
