import 'dotenv/config';
import { getImprestBridge } from '@/services/imprest-engine';

async function main() {
  const b = await getImprestBridge(new Date(process.argv[2] ?? '2026-12-15T00:00:00Z'));
  console.log(`as at ${b.asOf}`);
  for (const a of b.accounts) {
    console.log(`  ${a.code} ${a.custodian}: funded ${a.disbursedNgn} repaid ${a.repaidNgn} cash ${a.cashWithCustodianNgn} entries ${a.entries}`);
  }
  console.log(`  disbursed      ${b.disbursedNgn.toFixed(2)}`);
  console.log(`  repaid         ${b.repaidNgn.toFixed(2)}`);
  console.log(`  expenses       ${b.expensesNgn.toFixed(2)} (${b.expenseCount} rows, ${b.firstExpense} → ${b.lastExpense})`);
  console.log(`  AVAILABLE      ${b.availableNgn.toFixed(2)}  overspent=${b.overspent}  utilised=${b.utilisedPct}%`);
  process.exit(0);
}
void main();
