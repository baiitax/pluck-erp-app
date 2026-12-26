#!/usr/bin/env bash
# ============================================================================
#  SUPABASE -> MANAGED POSTGRESQL + CLOUDFLARE R2 MIGRATION
# ----------------------------------------------------------------------------
#  One-shot, operator-run cutover script (see docs/CLOUDFLARE_MIGRATION_RUNBOOK.md):
#    1. pg_dump Supabase in custom format (--no-owner --no-privileges),
#       excluding Supabase-only internal schemas (auth, storage, realtime,
#       supabase_functions, vault, graphql_public) while preserving public,
#       pgcrypto, btree_gist, _prisma_migrations and every trigger/function.
#    2. TOC-filter the dump (defence in depth) and restore into the target
#       with --single-transaction --exit-on-error.
#    3. Sync Supabase Storage objects to Cloudflare R2 (S3-compatible rclone;
#       skipped with a warning when SUPABASE_STORAGE_* / R2_* are unset).
#    4. Verify the target: scripts/pre-cutover-preflight.ts +
#       scripts/verify-financial-reconciliation.ts.
#
#  Required env: SUPABASE_DIRECT_URL, TARGET_POSTGRES_DIRECT_URL
#  Optional env: RCLONE_REMOTE (default r2:pluck-erp-documents),
#                SUPABASE_STORAGE_S3_ENDPOINT, SUPABASE_STORAGE_ACCESS_KEY_ID,
#                SUPABASE_STORAGE_SECRET_ACCESS_KEY (+ RCLONE_CONFIG_R2_*),
#                REPORTING_DATE (YYYY-MM-DD for the reconciliation gate)
#  The script refuses to run when source and target are the same database.
# ============================================================================
set -euo pipefail

: "${SUPABASE_DIRECT_URL:?SUPABASE_DIRECT_URL is required}"
: "${TARGET_POSTGRES_DIRECT_URL:?TARGET_POSTGRES_DIRECT_URL is required}"
if [ "$SUPABASE_DIRECT_URL" = "$TARGET_POSTGRES_DIRECT_URL" ]; then
  echo "ERROR: source and target are the same URL — refusing to overwrite the source." >&2
  exit 1
fi

SUPABASE_INTERNAL_SCHEMAS="auth storage realtime supabase_functions vault graphql_public"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
DUMP="$WORK/supabase.dump"

echo "== [1/4] Dumping Supabase PostgreSQL (custom format) =="
EXCLUDE_ARGS=()
for schema in $SUPABASE_INTERNAL_SCHEMAS; do
  EXCLUDE_ARGS+=(--exclude-schema="$schema")
done
pg_dump --format=custom --no-owner --no-privileges \
  "${EXCLUDE_ARGS[@]}" \
  --dbname="$SUPABASE_DIRECT_URL" --file="$DUMP"
echo "dump bytes: $(stat -c%s "$DUMP" 2>/dev/null || stat -f%z "$DUMP")"

echo "== [2/4] TOC-filtering Supabase-internal schemas and restoring =="
pg_restore --list "$DUMP" > "$WORK/full.toc"
grep -vE "; [0-9]+ [0-9]+ .* (${SUPABASE_INTERNAL_SCHEMAS// /|})([[:space:]]|;|$)" "$WORK/full.toc" > "$WORK/filtered.toc" || true
if grep -qE "; [0-9]+ [0-9]+ .* (${SUPABASE_INTERNAL_SCHEMAS// /|})([[:space:]]|;|$)" "$WORK/filtered.toc"; then
  echo "ERROR: Supabase-internal schemas remain in the filtered TOC" >&2
  exit 1
fi
for required in trg_audit_logs_immutable trg_journal_entry_balanced; do
  grep -q "$required" "$WORK/filtered.toc" || { echo "ERROR: $required missing from TOC — aborting" >&2; exit 1; }
done
pg_restore --single-transaction --exit-on-error --no-owner --no-privileges \
  -L "$WORK/filtered.toc" --dbname="$TARGET_POSTGRES_DIRECT_URL" "$DUMP"
echo "restore complete"

echo "== [3/4] Syncing Supabase Storage objects to Cloudflare R2 =="
RCLONE_REMOTE="${RCLONE_REMOTE:-r2:pluck-erp-documents}"
if [ -n "${SUPABASE_STORAGE_S3_ENDPOINT:-}" ] && [ -n "${SUPABASE_STORAGE_ACCESS_KEY_ID:-}" ] && [ -n "${SUPABASE_STORAGE_SECRET_ACCESS_KEY:-}" ]; then
  export RCLONE_CONFIG_SUPABASE_TYPE=s3
  export RCLONE_CONFIG_SUPABASE_PROVIDER=Minio
  export RCLONE_CONFIG_SUPABASE_ENDPOINT="$SUPABASE_STORAGE_S3_ENDPOINT"
  export RCLONE_CONFIG_SUPABASE_ACCESS_KEY_ID="$SUPABASE_STORAGE_ACCESS_KEY_ID"
  export RCLONE_CONFIG_SUPABASE_SECRET_ACCESS_KEY="$SUPABASE_STORAGE_SECRET_ACCESS_KEY"
  rclone sync "supabase:pluck-storage" "${RCLONE_REMOTE}"
  echo "storage sync complete"
else
  echo "WARNING: SUPABASE_STORAGE_* not set — skipping object sync (run rclone by hand)." >&2
fi

echo "== [4/4] Verifying target database =="
cd "$(dirname "$0")/.."
TARGET_DATABASE_URL="$TARGET_POSTGRES_DIRECT_URL" npx tsx scripts/pre-cutover-preflight.ts
PLUCK_DATABASE_URL="$TARGET_POSTGRES_DIRECT_URL" npx tsx scripts/verify-financial-reconciliation.ts "${REPORTING_DATE:-$(date -u +%F)}"
echo "== Migration verification complete =="
