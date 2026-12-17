/**
 * ============================================================================
 *  WIPE FARM DATA — start the poultry division from a clean pen
 *  ---------------------------------------------------------------------------
 *  Operator request: "clear all data of the Farm except the users".
 *
 *  What it clears (in FK-safe order, one transaction, idempotent):
 *
 *    farm_sale_lines          farm gate sale lines
 *    farm_sale_orders         farm gate sales
 *    vaccination_schedules    health book entries
 *    daily_egg_collections    egg collections
 *    egg_room_stocks          egg room (stock reset by deleting the rows)
 *    daily_flock_logs         daily pen logs
 *    feed_milling_runs        feed mill runs
 *    farm_input_transactions  store movements
 *    flock_batches            flocks (the IAS 41 biological asset ledger)
 *    farm_daily_reports       generated daily reports
 *    expenses                 POULTRY_FARM division only
 *    journal_lines + journal_entries   POULTRY_FARM division only (poultry GL)
 *
 *  What it keeps, and why:
 *
 *    users, farm_managers     the accounts — explicitly exempt
 *    farm_sites, poultry_houses   master data: the farm's address book
 *    farm_input_items         the item catalogue — but qty and carrying value
 *                             are RESET TO ZERO so the store starts empty
 *    gl_accounts              the chart of accounts (0017/0018 seed)
 *
 *  Every house goes back to EMPTY_CLEAN with currentBirdCount = 0, because the
 *  flock that made it ACTIVE_FLOCK no longer exists. Users are untouched.
 *
 *  Run:  npx tsx scripts/wipe-farm-data.ts            (dry run: report only)
 *        npx tsx scripts/wipe-farm-data.ts --apply    (perform the wipe)
 * ============================================================================
 */

import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '@/generated/prisma/client';

const APPLY = process.argv.includes('--apply');

async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });

  const before = {
    users: await prisma.user.count(),
    farmManagers: await prisma.farmManager.count(),
    farmSites: await prisma.farmSite.count(),
    poultryHouses: await prisma.poultryHouse.count(),
    farmInputItems: await prisma.farmInputItem.count(),
    flocks: await prisma.flockBatch.count(),
    logs: await prisma.dailyFlockLog.count(),
    eggs: await prisma.dailyEggCollection.count(),
    eggRoom: await prisma.eggRoomStock.count(),
    inputTxs: await prisma.farmInputTransaction.count(),
    millingRuns: await prisma.feedMillingRun.count(),
    sales: await prisma.farmSaleOrder.count(),
    saleLines: await prisma.farmSaleLine.count(),
    vaccinations: await prisma.vaccinationSchedule.count(),
    farmExpenses: await prisma.expense.count({ where: { division: 'POULTRY_FARM' } }),
    farmJournals: await prisma.journalEntry.count({ where: { division: 'POULTRY_FARM' } }),
    farmReportCount: await prisma.farmDailyReport.count(),
  };

  console.log('\nBEFORE');
  for (const [k, v] of Object.entries(before)) console.log(`  ${k.padEnd(18)} ${v}`);

  if (!APPLY) {
    console.log('\nDRY RUN — nothing was changed. Re-run with --apply to perform the wipe.\n');
    await prisma.$disconnect();
    return;
  }

  const result = await prisma.$transaction(async (tx) => {
    // 1. sales + lines (lines cascade, but be explicit for order/idempotency)
    const saleLines = await tx.farmSaleLine.deleteMany({});
    const sales = await tx.farmSaleOrder.deleteMany({});

    // 2. flock-dependent records
    const vaccinations = await tx.vaccinationSchedule.deleteMany({});
    const eggs = await tx.dailyEggCollection.deleteMany({});
    const logs = await tx.dailyFlockLog.deleteMany({});

    // 3. store: input movements block the milling runs (FK SetNull, but delete first)
    const inputTxs = await tx.farmInputTransaction.deleteMany({});
    const millingRuns = await tx.feedMillingRun.deleteMany({});
    const eggRoom = await tx.eggRoomStock.deleteMany({});

    // 4. the biological asset ledger itself
    const flocks = await tx.flockBatch.deleteMany({});

    // 5. reports (farm data; table may not exist in very old environments)
    const reports = await tx.farmDailyReport.deleteMany({});

    // 6. POULTRY_FARM expenses only — the export expense book is untouched
    const expenses = await tx.expense.deleteMany({ where: { division: 'POULTRY_FARM' } });

    // 7. poultry GL: journal lines cascade from the entry, delete entries explicitly
    const journals = await tx.journalEntry.deleteMany({ where: { division: 'POULTRY_FARM' } });

    // 8. Reset the store: keep the item catalogue, empty the quantities
    const items = await tx.farmInputItem.updateMany({
      data: { currentQty: '0', movingAvgUnitCostNgn: '0', carryingValueNgn: '0' },
    });

    // 9. Reset houses: no flock stands in them any more
    const houses = await tx.poultryHouse.updateMany({
      data: { currentBirdCount: 0, biosecurityStatus: 'EMPTY_CLEAN' },
    });

    return {
      saleLines: saleLines.count, sales: sales.count, vaccinations: vaccinations.count,
      eggs: eggs.count, logs: logs.count, inputTxs: inputTxs.count, millingRuns: millingRuns.count,
      eggRoom: eggRoom.count, flocks: flocks.count, reports: reports.count,
      expenses: expenses.count, journals: journals.count, itemsReset: items.count, housesReset: houses.count,
    };
  });

  const after = {
    users: await prisma.user.count(),
    farmManagers: await prisma.farmManager.count(),
    farmSites: await prisma.farmSite.count(),
    poultryHouses: await prisma.poultryHouse.count(),
    farmInputItems: await prisma.farmInputItem.count(),
    flocks: await prisma.flockBatch.count(),
    logs: await prisma.dailyFlockLog.count(),
    eggs: await prisma.dailyEggCollection.count(),
    eggRoom: await prisma.eggRoomStock.count(),
    inputTxs: await prisma.farmInputTransaction.count(),
    millingRuns: await prisma.feedMillingRun.count(),
    sales: await prisma.farmSaleOrder.count(),
    saleLines: await prisma.farmSaleLine.count(),
    vaccinations: await prisma.vaccinationSchedule.count(),
    farmExpenses: await prisma.expense.count({ where: { division: 'POULTRY_FARM' } }),
    farmJournals: await prisma.journalEntry.count({ where: { division: 'POULTRY_FARM' } }),
    farmReportCount: await prisma.farmDailyReport.count(),
  };

  console.log('\nDELETED / RESET');
  for (const [k, v] of Object.entries(result)) console.log(`  ${k.padEnd(18)} ${v}`);

  console.log('\nAFTER');
  for (const [k, v] of Object.entries(after)) console.log(`  ${k.padEnd(18)} ${v}`);

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
