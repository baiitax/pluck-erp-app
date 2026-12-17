-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0018_poultry_clearing_accounts
--  ---------------------------------------------------------------------------
--  Three settlement accounts the poultry journal was missing. Without them the
--  posting layer was forced to contra sales against 6120 (farm overhead) and
--  DOC/feed receipts against 1440 (the asset being debited), which netted the
--  entry to zero and left the feed store carrying a negative balance.
--
--    1110  Farm Cash & Bank        (ASSET)      — cash imprest and bank receipts
--    1120  Farm Trade Receivables  (ASSET)      — credit sales to traders
--    2110  Farm Trade Payables     (LIABILITY)  — DOC, feed and vet bought on credit
--
--  Additive: three INSERTs, ON CONFLICT DO NOTHING.
-- ============================================================================

INSERT INTO public.gl_accounts (id, account_code, name, account_type, division, is_active, created_at, updated_at)
VALUES
  (gen_random_uuid(), '1110', 'Farm Cash & Bank',       'ASSET',     'POULTRY_FARM', TRUE, now(), now()),
  (gen_random_uuid(), '1120', 'Farm Trade Receivables', 'ASSET',     'POULTRY_FARM', TRUE, now(), now()),
  (gen_random_uuid(), '2110', 'Farm Trade Payables',    'LIABILITY', 'POULTRY_FARM', TRUE, now(), now())
ON CONFLICT (account_code) DO NOTHING;
