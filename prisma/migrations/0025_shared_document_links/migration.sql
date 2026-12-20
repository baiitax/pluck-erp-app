-- ============================================================================
--  0025 — SHARED DOCUMENT LINKS (branded shareable document portal)
--  ---------------------------------------------------------------------------
--  ADDITIVE ONLY. One new table `shared_document_links` backs the /share/[token]
--  portal: the token is stored as its SHA-256 digest (never the raw value), the
--  human-verifiable `share_ref` (SHR-YYMM-NNNN) names the paper, and the link
--  lifecycle (expiry, revoke, view count) is tracked on the row.
--
--  No existing table, column, constraint or index is touched. Rollback: drop
--  the table; nothing else depends on it.
-- ============================================================================

CREATE TABLE IF NOT EXISTS "shared_document_links" (
    "id"                UUID         NOT NULL DEFAULT gen_random_uuid(),
    "token_hash"        VARCHAR(64)  NOT NULL,
    "share_ref"         VARCHAR(40)  NOT NULL,
    "document_kind"     VARCHAR(60)  NOT NULL,
    "source_entity_type" VARCHAR(60) NOT NULL,
    "source_entity_id"  VARCHAR(80)  NOT NULL,
    "title"             VARCHAR(200) NOT NULL,
    "recipient_label"   VARCHAR(160),
    "pin_code_hash"     VARCHAR(255),
    "allow_pdf_download" BOOLEAN     NOT NULL DEFAULT true,
    "expires_at"        TIMESTAMPTZ(6),
    "revoked_at"        TIMESTAMPTZ(6),
    "revoked_by_id"     UUID,
    "view_count"        INTEGER      NOT NULL DEFAULT 0,
    "last_viewed_at"    TIMESTAMPTZ(6),
    "created_by_id"     UUID         NOT NULL,
    "created_at"        TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"        TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shared_document_links_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "shared_document_links_token_hash_key"
    ON "shared_document_links" ("token_hash");

CREATE UNIQUE INDEX IF NOT EXISTS "shared_document_links_share_ref_key"
    ON "shared_document_links" ("share_ref");

CREATE INDEX IF NOT EXISTS "shared_document_links_document_kind_source_entity_id_idx"
    ON "shared_document_links" ("document_kind", "source_entity_id");

CREATE INDEX IF NOT EXISTS "shared_document_links_created_by_id_created_at_idx"
    ON "shared_document_links" ("created_by_id", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "shared_document_links_expires_at_idx"
    ON "shared_document_links" ("expires_at");

CREATE INDEX IF NOT EXISTS "shared_document_links_revoked_at_idx"
    ON "shared_document_links" ("revoked_at");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'shared_document_links_created_by_id_fkey'
    ) THEN
        ALTER TABLE "shared_document_links"
            ADD CONSTRAINT "shared_document_links_created_by_id_fkey"
            FOREIGN KEY ("created_by_id") REFERENCES "users" ("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'shared_document_links_revoked_by_id_fkey'
    ) THEN
        ALTER TABLE "shared_document_links"
            ADD CONSTRAINT "shared_document_links_revoked_by_id_fkey"
            FOREIGN KEY ("revoked_by_id") REFERENCES "users" ("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;
