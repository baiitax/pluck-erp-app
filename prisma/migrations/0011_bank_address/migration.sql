-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0011_bank_address
--  ---------------------------------------------------------------------------
--  The wire-transfer letter prints the beneficiary bank's branch address and
--  its correspondent bank. Neither was recorded anywhere:
--    • bank_accounts had no address column at all, and
--    • intermediary_bank existed but was NULL on every account.
--
--  A wire instruction without the bank's address is not a wire instruction a
--  buyer's bank will act on, so the column is added and the receiving USD
--  account is filled from the instruction letter the company issued for
--  PO 26-12897/0.
-- ============================================================================

ALTER TABLE bank_accounts ADD COLUMN IF NOT EXISTS bank_address VARCHAR(240);

COMMENT ON COLUMN bank_accounts.bank_address IS
  'Branch address of the beneficiary bank, printed on the wire-transfer instruction letter.';

UPDATE bank_accounts
   SET bank_address = '35 Marina, Lagos, Nigeria',
       intermediary_bank = COALESCE(NULLIF(intermediary_bank, ''), 'CITIBANK, NEW YORK'),
       updated_at = now()
 WHERE account_number = '2047968312'
   AND bank_name = 'First Bank';
