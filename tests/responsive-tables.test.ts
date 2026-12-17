import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Responsive / print invariants for wide tables.
 *
 * Two ways a table breaks on the shop floor: on a 375px phone a 7-column ledger
 * pushes the whole page sideways (no wrapper), and when the same page is
 * printed the wrapper that was meant to make it scrollable instead clips the
 * right-hand columns (no print override). Both are checked from source because
 * neither is visible in a jsdom render.
 */

const ROOT = path.resolve(__dirname, '..');

function read(file: string): string {
  return readFileSync(path.join(ROOT, file), 'utf8');
}

/** Every dashboard page that renders a raw <table>, with its source. */
function dashboardPages(): Array<{ file: string; src: string }> {
  const { readdirSync, statSync } = require('node:fs') as typeof import('node:fs');
  const out: Array<{ file: string; src: string }> = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry === 'page.tsx') {
        const src = readFileSync(full, 'utf8');
        if (src.includes('<table')) out.push({ file: full, src });
      }
    }
  };
  walk(path.join(ROOT, 'src', 'app', '(dashboard)'));
  return out;
}

describe('wide tables scroll on a phone and do not clip when printed', () => {
  it('every raw <table> sits inside an overflow-x-auto wrapper', () => {
    const offenders: string[] = [];
    for (const { file, src } of dashboardPages()) {
      const lines = src.split('\n');
      lines.forEach((line, i) => {
        if (!line.includes('<table')) return;
        // Look back to the nearest opening container: that is the wrapper the
        // table actually sits in, however far above it the tag happens to be.
        let wrapper = '';
        for (let j = i - 1; j >= Math.max(0, i - 60); j -= 1) {
          const candidate = lines[j]!;
          if (candidate.includes('<section') || candidate.includes('<div')) {
            wrapper = candidate;
            break;
          }
        }
        if (!wrapper.includes('overflow-x-auto') && !wrapper.includes('overflow-auto')) {
          offenders.push(`${path.relative(ROOT, file)}:${i + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('the scroll wrappers carry a print override so a print job is not clipped', () => {
    const offenders: string[] = [];
    for (const { file, src } of dashboardPages()) {
      const lines = src.split('\n');
      lines.forEach((line, i) => {
        if (!line.includes('overflow-x-auto')) return;
        if (line.includes('print:overflow-visible')) return;
        offenders.push(`${path.relative(ROOT, file)}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it('the global print stylesheet un-clips scroll wrappers as a backstop', () => {
    const css = read('src/app/globals.css');
    const printBlock = css.slice(css.indexOf('@media print'));
    expect(printBlock).toContain('[class*="overflow-x-auto"]');
    expect(printBlock).toMatch(/overflow:\s*visible\s*!important/);
  });
});
