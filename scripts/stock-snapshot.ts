/**
 * Print the live stock position cell by cell — the same numbers the
 * reconciliation page and the dashboards read, straight from the engine.
 *
 *   npx tsx scripts/stock-snapshot.ts [YYYY-MM-DD ...]
 */
import 'dotenv/config';
import Decimal from 'decimal.js';

import { getStockOnHand } from '../src/services/stock-reconciliation-engine';

async function snapshot(iso: string) {
  const cells = await getStockOnHand(new Date(`${iso}T00:00:00.000Z`));
  const nonZero = cells.filter((c) => !c.onHandKg.isZero());
  const total = (stage: string) =>
    cells.filter((c) => c.stage === stage).reduce((acc, c) => acc.plus(c.onHandKg), new Decimal(0));

  console.log(`\n=== ${iso} · ${nonZero.length} non-zero of ${cells.length} cells ===`);
  for (const c of nonZero.sort((a, b) => a.label.localeCompare(b.label))) {
    console.log(`  ${c.label.padEnd(48)} ${c.onHandKg.toFixed(3).padStart(15)} kg`);
  }
  console.log(
    `  TOTALS  raw ${total('RAW').toFixed(3)} · clean ${total('CLEAN').toFixed(3)} · waste ${total('WASTE').toFixed(3)}`,
  );
}

(async () => {
  const days = process.argv.slice(2);
  for (const day of days.length > 0 ? days : [new Date().toISOString().slice(0, 10)]) {
    await snapshot(day);
  }
  process.exit(0);
})();
