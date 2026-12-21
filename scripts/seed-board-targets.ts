/** Idempotent seed of the 20 Board-resolved KPI targets (0027). */
import 'dotenv/config';
process.env.DB_SSL ??= 'require';

(async () => {
  const { seedBoardKpiTargets } = await import('../src/services/analytics/board-targets-engine');
  const result = await seedBoardKpiTargets();
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
})();
