-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0017_poultry_gl_accounts
--  ---------------------------------------------------------------------------
--  Chart-of-accounts corrections for the poultry division. The brief pins the
--  meaning of each seeded code:
--
--    1440  Feed & grain inventory        (asset)
--    1450  Vet pharmacy & vaccine store  (asset)   <- was mislabelled
--    1470  Egg room inventory            (asset)   <- new: IAS 2 egg stock
--    1550  Biological asset - growing    (asset)
--    1560  Biological asset - layer      (asset)
--    1569  Accumulated flock amortization (contra-asset)
--    4130  Egg sales revenue             (revenue)
--    4140  Bird & manure revenue         (revenue)
--    5130  Flock amortization / feed COGS (expense)
--    5140  Abnormal mortality loss       (expense)
--    6120  Farm-house overhead           (expense)
--
--  1450 carries the pharmacy because feed issues credit 1440 and veterinary
--  issues credit 1450 (`Dr 1550 / Cr 1440` for feed, `Dr 1550 / Cr 1450` for
--  vet). Egg production transfers the laying flock's daily cost into egg-room
--  inventory, which needs its own asset account to keep the journal balanced —
--  that is 1470. 1569 is re-typed CONTRA_ASSET so the balance sheet subtracts
--  it without a hard-coded sign.
--
--  Additive: UPDATE of a name/type on seeded rows, INSERT of one new row.
-- ============================================================================

UPDATE public.gl_accounts SET name = 'Feed & Grain Store', updated_at = now()
 WHERE account_code = '1440';

UPDATE public.gl_accounts SET name = 'Vet Pharmacy & Vaccine Store', updated_at = now()
 WHERE account_code = '1450';

UPDATE public.gl_accounts SET account_type = 'CONTRA_ASSET', updated_at = now()
 WHERE account_code = '1569';

INSERT INTO public.gl_accounts (id, account_code, name, account_type, division, is_active, created_at, updated_at)
VALUES (gen_random_uuid(), '1470', 'Egg Room Inventory', 'ASSET', 'POULTRY_FARM', TRUE, now(), now())
ON CONFLICT (account_code) DO NOTHING;
