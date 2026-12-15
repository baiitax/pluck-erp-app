import 'dotenv/config';
import { getCorporatePayablesPosition } from '@/services/receivables-payables-engine';

async function main() {
  for (const day of process.argv.slice(2)) {
    const p = await getCorporatePayablesPosition(new Date(`${day}T00:00:00Z`));
    console.log(`\n=== payables as at ${day} ===`);
    for (const r of p.positions) {
      console.log(`  ${r.creditorName.padEnd(30)} ${r.payableRef.padEnd(16)} due ${r.dueDate ? r.dueDate.toISOString().slice(0,10) : '—'}  obligation ${r.totalObligationNgn.toFixed(2).padStart(15)}  settled ${r.settledNgn.toFixed(2).padStart(15)}  OUT ${r.outstandingNgn.toFixed(2).padStart(15)}${r.overdue ? '  OVERDUE' : ''}`);
    }
    console.log(`  TOTAL outstanding ${p.totalOutstandingNgn.toFixed(2)} · current ${p.currentPayablesNgn.toFixed(2)} · overdue ${p.overduePayablesNgn.toFixed(2)} · maturing30 ${p.maturing30DaysNgn.toFixed(2)}`);
    for (const e of p.exceptions) console.log(`  ! ${e.code}: ${e.message}`);
  }
  process.exit(0);
}
void main();
