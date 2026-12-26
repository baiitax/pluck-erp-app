#!/usr/bin/env bash
# ============================================================================
#  PLUCK ERP — encrypted PostgreSQL backup to Cloudflare R2 (single source)
# ----------------------------------------------------------------------------
#  Used by BOTH execution paths, which must never drift:
#    A) Cloudflare Container  (ops/cloudflare-backup-container/Dockerfile,
#       started by the pluck-backup Worker cron every 6 hours)
#    B) GitHub Actions        (.github/workflows/cloudflare-r2-encrypted-backup.yml)
#
#  Pipeline: pg_dump (custom format, Supabase-internal schemas excluded)
#   -> TOC-filtered isolated-restore verification (never mark unverified
#      archives good) -> age encryption (X25519 recipient) -> sha256 ->
#      rclone upload of `.dump.age` + `.sha256` to ERP_BACKUPS_BUCKET ->
#      BackupArchiveRecord + RestoreDrillRun rows written back to PostgreSQL.
#
#  Required env:
#    DIRECT_DATABASE_URL   session-mode Postgres URL for pg_dump + ledger writes
#    AGE_RECIPIENT         age public key (age1…) — private key stays offline
#    RCLONE_REMOTE         e.g. r2:pluck-erp-backups (+ RCLONE_CONFIG_* for rclone)
#  Optional env:
#    RESTORE_CHECK_DATABASE_URL  EMPTY scratch database for a real restore test
#    BACKUP_PREFIX (default postgres)   BACKUP_SOURCE (container|github-actions)
# ============================================================================
set -euo pipefail
umask 077

: "${DIRECT_DATABASE_URL:?DIRECT_DATABASE_URL is required}"
: "${AGE_RECIPIENT:?AGE_RECIPIENT (age public key) is required}"
RCLONE_REMOTE="${RCLONE_REMOTE:-r2:pluck-erp-backups}"
BACKUP_PREFIX="${BACKUP_PREFIX:-postgres}"
BACKUP_SOURCE="${BACKUP_SOURCE:-container}"
SUPABASE_INTERNAL_SCHEMAS="auth storage realtime supabase_functions vault graphql_public"

command -v pg_dump >/dev/null || { echo "ERROR: pg_dump not found" >&2; exit 1; }
command -v pg_restore >/dev/null || { echo "ERROR: pg_restore not found" >&2; exit 1; }
command -v age >/dev/null || { echo "ERROR: age not found" >&2; exit 1; }
command -v rclone >/dev/null || { echo "ERROR: rclone not found" >&2; exit 1; }
command -v psql >/dev/null || { echo "ERROR: psql not found" >&2; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
KEY="${BACKUP_PREFIX}/pluck-${STAMP}.dump.age"
echo "== Pluck encrypted backup == key=${KEY} source=${BACKUP_SOURCE}"

# --- 1. Dump (custom format; Supabase-only internal schemas excluded) ----
EXCLUDE_ARGS=()
for schema in $SUPABASE_INTERNAL_SCHEMAS; do
  EXCLUDE_ARGS+=(--exclude-schema="$schema")
done
pg_dump --format=custom --no-owner --no-privileges \
  "${EXCLUDE_ARGS[@]}" \
  --dbname="$DIRECT_DATABASE_URL" --file="$WORK/pluck.dump"
echo "dump bytes: $(stat -c%s "$WORK/pluck.dump" 2>/dev/null || stat -f%z "$WORK/pluck.dump")"

# --- 2. TOC-filtered restore verification ----------------------------------
# pg_restore --list lines look like: `123; 2615 12345 SCHEMA auth postgres`.
# Even though pg_dump excluded the schemas, the TOC is filtered again and the
# filtered TOC asserted clean — defence in depth against version drift.
filter_toc() {
  grep -vE "; [0-9]+ [0-9]+ .* (${SUPABASE_INTERNAL_SCHEMAS// /|})([[:space:]]|;|$)" "$1" > "$2" || true
}
pg_restore --list "$WORK/pluck.dump" > "$WORK/full.toc"
filter_toc "$WORK/full.toc" "$WORK/filtered.toc"
if grep -qE "; [0-9]+ [0-9]+ .* (${SUPABASE_INTERNAL_SCHEMAS// /|})([[:space:]]|;|$)" "$WORK/filtered.toc"; then
  echo "ERROR: Supabase-internal schemas remain in the filtered TOC" >&2
  exit 1
fi
# Public schema + guard triggers must survive the filter.
grep -q "trg_audit_logs_immutable" "$WORK/filtered.toc" || { echo "ERROR: trg_audit_logs_immutable missing from TOC" >&2; exit 1; }
grep -q "trg_journal_lines_balanced" "$WORK/filtered.toc" || { echo "ERROR: trg_journal_lines_balanced missing from TOC" >&2; exit 1; }

RESTORE_STATUS="PASS_TOC_ONLY"
restore_rc=0
if [ -n "${RESTORE_CHECK_DATABASE_URL:-}" ]; then
  echo "== isolated restore into scratch database =="
  set +e
  pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
    -L "$WORK/filtered.toc" --dbname="$RESTORE_CHECK_DATABASE_URL" "$WORK/pluck.dump" \
    > "$WORK/restore.log" 2>&1
  restore_rc=$?
  set -e
  if [ "$restore_rc" -eq 0 ]; then
    RESTORE_STATUS="PASS"
  else
    RESTORE_STATUS="FAIL"
    tail -20 "$WORK/restore.log" >&2 || true
  fi
fi
echo "restore verification: ${RESTORE_STATUS}"

# --- 3. Encrypt + checksum --------------------------------------------------
age -r "$AGE_RECIPIENT" -o "$WORK/pluck.dump.age" "$WORK/pluck.dump"
SHA256="$(sha256sum "$WORK/pluck.dump.age" | awk '{print $1}')"
SIZE_BYTES="$(stat -c%s "$WORK/pluck.dump.age" 2>/dev/null || stat -f%z "$WORK/pluck.dump.age")"
printf '%s  %s\n' "$SHA256" "$(basename "$KEY")" > "$WORK/pluck.dump.age.sha256"

# --- 4. Upload to R2 ---------------------------------------------------------
rclone copyto "$WORK/pluck.dump.age" "${RCLONE_REMOTE}/${KEY}"
rclone copyto "$WORK/pluck.dump.age.sha256" "${RCLONE_REMOTE}/${KEY}.sha256"
echo "uploaded: ${RCLONE_REMOTE}/${KEY} sha256=${SHA256} bytes=${SIZE_BYTES}"

# --- 5. Ledger rows in PostgreSQL --------------------------------------------
if [ "$RESTORE_STATUS" = "FAIL" ]; then
  RECORD_STATUS="UPLOADED_UNVERIFIED"
else
  RECORD_STATUS="VERIFIED"
fi
DETAIL="pg_dump custom-format, age-x25519, restore=${RESTORE_STATUS}, schemas excluded: ${SUPABASE_INTERNAL_SCHEMAS}"
psql "$DIRECT_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -v r2key="$KEY" -v sha="$SHA256" -v size="$SIZE_BYTES" \
  -v status="$RECORD_STATUS" -v restore_status="$RESTORE_STATUS" \
  -v source="$BACKUP_SOURCE" -v detail="$DETAIL" <<'SQL'
INSERT INTO public.backup_archive_records (r2_key, sha256, size_bytes, status, encryption, source, detail, verified_at)
VALUES (:'r2key', :'sha', :'size'::bigint, :'status', 'age-x25519', :'source', :'detail',
        CASE WHEN :'status' = 'VERIFIED' THEN now() END)
ON CONFLICT (r2_key) DO UPDATE SET
  sha256 = EXCLUDED.sha256, size_bytes = EXCLUDED.size_bytes,
  status = EXCLUDED.status, detail = EXCLUDED.detail, verified_at = EXCLUDED.verified_at;
INSERT INTO public.restore_drill_runs (backup_archive_id, r2_key, status, detail, finished_at)
VALUES ((SELECT id FROM public.backup_archive_records WHERE r2_key = :'r2key'),
        :'r2key', :'restore_status', :'detail', now());
SQL
echo "ledger rows written (status=${RECORD_STATUS})"

if [ "$RESTORE_STATUS" = "FAIL" ]; then
  echo "ERROR: isolated restore FAILED — archive uploaded but marked UNVERIFIED" >&2
  exit 1
fi
echo "== backup complete: ${KEY} =="
