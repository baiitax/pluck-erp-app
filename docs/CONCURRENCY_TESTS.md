# PostgreSQL concurrency regression tests

`tests/concurrency-locks.test.ts` executes the actual customer receipt, corporate settlement, and stock-purchase approval server actions with authentication and cache revalidation mocked. It verifies two distinct backend PIDs before running concurrent `Promise.all` mutations; the single-backend preview PGlite server cannot establish true transaction concurrency.

The suite is **skipped** unless `TEST_DATABASE_URL` is supplied. It refuses production mode, a non-loopback host, or a database name other than `pluck_concurrency_test`. It creates fresh, randomly named fixtures and leaves them in the dedicated database because the audit table is append-only. Never use a preview, shared, or production database.

## Setup and run

On an isolated local PostgreSQL server (example port 55433), create an empty database named `pluck_concurrency_test`. Apply, in this order, `prisma/migrations/0000_init_schema/migration.sql`, `prisma/migrations/0001_financial_constraints/migration.sql`, `prisma/migrations/0002_phase2_extensions/migration.sql`, `prisma/migrations/0003_phase2_constraints/migration.sql`, and `prisma/migrations/0004_legacy_etl_support/migration.sql` with `psql -v ON_ERROR_STOP=1`. Replace the user and port in the URL as appropriate:

```sh
TEST_DATABASE_URL='postgresql://user@127.0.0.1:55433/pluck_concurrency_test?sslmode=disable' \
  npx vitest run tests/concurrency-locks.test.ts
```

To run the full suite with these integration tests enabled, use the same environment variable with `npx vitest run`. Without it, the concurrency tests are skipped, not passed.

## Evidence from this run

On 2026-12-14 the test database was isolated PostgreSQL 17.12; four tests passed: distinct concurrent backend sessions, two simultaneous 75% customer receipts (one committed), two simultaneous 75% payable settlements (one committed), and two approvals of one purchase (one inventory movement and one audit row). This covers those actions only; it does not certify all inventory writers or Phase 4 UI workflows.
