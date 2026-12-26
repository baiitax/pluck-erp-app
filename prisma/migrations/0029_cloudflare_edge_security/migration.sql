-- ============================================================================
--  0029 — CLOUDFLARE EDGE SECURITY, AUDIT ATTRIBUTION & ENCRYPTED BACKUPS
-- ----------------------------------------------------------------------------
--  Additive only: no table, column, trigger, extension or row is dropped or
--  altered. The Cloudflare Workers runtime (OpenNext + Hyperdrive) keeps the
--  same managed PostgreSQL, so every existing PL/pgSQL trigger (including
--  trg_audit_logs_immutable and trg_journal_entry_balanced), the pgcrypto /
--  btree_gist extensions and every SELECT ... FOR UPDATE ledger path survive
--  unchanged. This migration only ADDS:
--    * audit_logs.request_id / country_code   (CF-Ray + cf-ipcountry)
--    * security_ip_blocks                     (durable IP quarantine)
--    * security_events                        (edge security forensics)
--    * edge_flags                             (KV fallback flags, e.g. freeze)
--    * backup_archive_records / restore_drill_runs (pg_dump -> R2 pipeline)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ----------------------------------------------------------------------------
-- Cloudflare request attribution on the immutable audit trail.
-- request_id carries the Cloudflare Ray ID (cf-ray) when present; country_code
-- carries cf-ipcountry. Both nullable: Node/Vercel-era rows simply have NULLs.
-- ----------------------------------------------------------------------------
ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS request_id  varchar(80),
  ADD COLUMN IF NOT EXISTS country_code varchar(2);

CREATE INDEX IF NOT EXISTS idx_audit_logs_request_id
  ON public.audit_logs (request_id) WHERE request_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- Durable IP quarantine. One row per address; blocking again refreshes the
-- reason/expiry (the edge-security service upserts on ip_address). KV mirrors
-- the active set for edge-speed reads, PostgreSQL stays authoritative.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.security_ip_blocks (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  ip_address  varchar(64) NOT NULL,
  reason      varchar(200) NOT NULL DEFAULT 'manual',
  blocked_by  varchar(120),
  expires_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_security_ip_blocks_ip UNIQUE (ip_address)
);

CREATE INDEX IF NOT EXISTS idx_security_ip_blocks_active
  ON public.security_ip_blocks (expires_at) WHERE expires_at IS NOT NULL;

-- ----------------------------------------------------------------------------
-- Edge security forensics: login lockouts, PIN failures, quarantine actions.
-- Written by src/services/technical/edge-security-kv.ts. Append-only by
-- convention (no UPDATE/DELETE paths in application code).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.security_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type   varchar(60)  NOT NULL,
  ip_address   varchar(64),
  country_code varchar(2),
  cf_ray       varchar(80),
  actor_id     uuid,
  detail       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_security_events_created
  ON public.security_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_security_events_ip
  ON public.security_events (ip_address, created_at DESC);

-- ----------------------------------------------------------------------------
-- Generic key/value flags mirrored from Cloudflare KV (ERP_SECURITY_KV) so
-- local Node runtimes without a KV binding share the same durable state:
-- maintenance write-freeze, quarantine mirrors, rate-limit reflections.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.edge_flags (
  key        varchar(120) PRIMARY KEY,
  value      jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- Encrypted pg_dump archives in Cloudflare R2 (ERP_BACKUPS_BUCKET).
-- The backup container / GitHub workflow writes one row per `.dump.age`
-- object plus its sha256; restore_drill_runs records each isolated-restore
-- verification. Readers: /settings/database (Director backup ledger).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.backup_archive_records (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  r2_key      varchar(500) NOT NULL,
  sha256      varchar(64)  NOT NULL,
  size_bytes  bigint       NOT NULL DEFAULT 0,
  status      varchar(30)  NOT NULL DEFAULT 'UPLOADED',
  encryption  varchar(40)  NOT NULL DEFAULT 'age-x25519',
  source      varchar(40)  NOT NULL DEFAULT 'container',
  detail      text,
  verified_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_backup_archive_records_r2_key UNIQUE (r2_key)
);

CREATE INDEX IF NOT EXISTS idx_backup_archive_records_created
  ON public.backup_archive_records (created_at DESC);

CREATE TABLE IF NOT EXISTS public.restore_drill_runs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_archive_id   uuid REFERENCES public.backup_archive_records(id) ON DELETE SET NULL,
  r2_key              varchar(500),
  status              varchar(30) NOT NULL DEFAULT 'STARTED',
  detail              text,
  started_at          timestamptz NOT NULL DEFAULT now(),
  finished_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_restore_drill_runs_created
  ON public.restore_drill_runs (created_at DESC);
