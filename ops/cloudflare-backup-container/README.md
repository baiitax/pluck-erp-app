# Pluck encrypted backup — Container (Option A) + GitHub Actions (Option B)

Both paths execute the identical `backup.sh`:

1. `pg_dump` custom format from `DIRECT_DATABASE_URL`, Supabase-internal
   schemas (`auth`, `storage`, `realtime`, `supabase_functions`, `vault`,
   `graphql_public`) excluded.
2. TOC filtering: `pg_restore --list` minus Supabase-internal schemas,
   asserted clean with `trg_audit_logs_immutable` /
   `trg_journal_entry_balanced` still present; with
   `RESTORE_CHECK_DATABASE_URL` set, a real isolated restore into the
   scratch database (`--single-transaction --exit-on-error`).
3. `age` encryption (X25519 recipient; private key stays offline) → `.dump.age`.
4. `rclone copyto` of the archive + `.sha256` sidecar to
   `r2:pluck-erp-backups` (= ERP_BACKUPS_BUCKET).
5. `backup_archive_records` + `restore_drill_runs` rows in PostgreSQL.

## Option A — Cloudflare Container

```bash
cd ops/cloudflare-backup-container
wrangler secret put DIRECT_DATABASE_URL
wrangler secret put AGE_RECIPIENT
wrangler secret put RCLONE_CONFIG_R2_ACCESS_KEY_ID
wrangler secret put RCLONE_CONFIG_R2_SECRET_ACCESS_KEY
wrangler secret put RCLONE_CONFIG_R2_ENDPOINT   # https://<account>.r2.cloudflarestorage.com
wrangler secret put RESTORE_CHECK_DATABASE_URL  # optional scratch DB
wrangler deploy                                  # cron: every 6 hours
```

## Option B — GitHub Actions (zero Container billing)

`.github/workflows/cloudflare-r2-encrypted-backup.yml` installs the same
tools and runs the same script on the same 6-hour schedule. It is gated on
the repository variable `CF_BACKUP_ENABLED=true` plus the `DIRECT_DATABASE_URL`,
`R2_*` and `RESTORE_CHECK_DATABASE_URL` secrets and the `AGE_RECIPIENT` variable.

Restore drill (manual): decrypt with the offline age key
(`age -d -i key.txt pluck-….dump.age > pluck.dump`), then
`pg_restore --exit-on-error -d <scratch-url> pluck.dump`.
