-- ============================================================================
--  0014 — ATH LIMITED: REMOVE A DOUBLE-SUBMITTED ₦5,000,000 SETTLEMENT
--  ---------------------------------------------------------------------------
--  `INV-260611-244` (ATH Limited, "Savings", obligation ₦15,000,000, due
--  11/10/2026) carries three settlements in the legacy source:
--
--      id 88  ₦10,000,000  2026-09-23  created 12:42:49
--      id 92  ₦ 5,000,000  2026-11-10  created 12:17:54
--      id 93  ₦ 5,000,000  2026-11-10  created 12:17:55   <-- one second later
--
--  Rows 92 and 93 are the same transfer captured twice by a double submit: the
--  same payable, amount, payment date, method, note and bank, one second apart.
--  Owner instruction (2026-12-15): the payment on this facility is ₦15,000,000,
--  not ₦20,000,000, so the second capture (PS-93) is removed.
--
--  The removal is recorded in `audit_logs` with the row it removed, so the
--  statement that a duplicate existed survives the delete. With ₦15,000,000
--  against a ₦15,000,000 obligation the facility is fully settled and the
--  ₦5,000,000 overpayment exception disappears.
--
--  Idempotent: re-running finds PS-93 already gone and does nothing.
-- ============================================================================

BEGIN;

INSERT INTO audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, ip_address, created_at)
SELECT gen_random_uuid(),
       'f24aaffa-ffef-4db2-8f6c-d994372dd106'::uuid,
       'DIRECTOR',
       'CORPORATE_PAYABLE',
       cp.id::text,
       'DELETE_SETTLEMENT',
       jsonb_build_object(
         'settlementRef', ps.settlement_ref,
         'payableRef', cp.payable_ref,
         'creditor', cp.creditor_name,
         'amountNgn', ps.amount_ngn::text,
         'settlementDate', ps.settlement_date::text,
         'notes', ps.notes,
         'reason', 'Double-submitted duplicate: legacy payment_records id 93, captured one second after id 92 with identical amount, date, method and note. Owner instruction 2026-12-15: the payment on INV-260611-244 is 15,000,000, not 20,000,000.'
       ),
       jsonb_build_object(
         'payableRef', cp.payable_ref,
         'paidAfterRemovalNgn', ((SELECT COALESCE(SUM(amount_ngn), 0) FROM payable_settlements s WHERE s.corporate_payable_id = cp.id) - ps.amount_ngn)::text,
         'obligationNgn', (cp.principal_ngn + cp.markup_ngn)::text
       ),
       NULL,
       now()
  FROM payable_settlements ps
  JOIN corporate_payables cp ON cp.id = ps.corporate_payable_id
 WHERE cp.payable_ref = 'INV-260611-244'
   AND ps.settlement_ref = 'PS-93'
   AND NOT EXISTS (
     SELECT 1 FROM audit_logs a
      WHERE a.entity_type = 'CORPORATE_PAYABLE'
        AND a.entity_id = cp.id::text
        AND a.action = 'DELETE_SETTLEMENT'
        AND a.before_json ->> 'settlementRef' = 'PS-93'
   );

DELETE FROM payable_settlements ps
 USING corporate_payables cp
 WHERE cp.id = ps.corporate_payable_id
   AND cp.payable_ref = 'INV-260611-244'
   AND ps.settlement_ref = 'PS-93';

-- The facility is now exactly settled: status and date follow the record.
UPDATE corporate_payables cp
   SET status = 'SETTLED',
       settled_at = COALESCE(cp.settled_at, (SELECT MAX(ps.settlement_date)::timestamptz FROM payable_settlements ps WHERE ps.corporate_payable_id = cp.id)),
       updated_at = now()
 WHERE cp.payable_ref = 'INV-260611-244'
   AND (cp.principal_ngn + cp.markup_ngn) <= (SELECT COALESCE(SUM(ps.amount_ngn), 0) FROM payable_settlements ps WHERE ps.corporate_payable_id = cp.id);

\echo '--- ATH LIMITED after the correction ---'
SELECT cp.payable_ref, cp.creditor_name,
       (cp.principal_ngn + cp.markup_ngn) AS obligation_ngn,
       COALESCE(SUM(ps.amount_ngn), 0) AS paid_ngn,
       (cp.principal_ngn + cp.markup_ngn) - COALESCE(SUM(ps.amount_ngn), 0) AS balance_ngn,
       COUNT(ps.id) AS payments,
       cp.status::text
  FROM corporate_payables cp
  LEFT JOIN payable_settlements ps ON ps.corporate_payable_id = cp.id
 WHERE cp.payable_ref = 'INV-260611-244'
 GROUP BY cp.id, cp.payable_ref, cp.creditor_name, cp.principal_ngn, cp.markup_ngn, cp.status;

\echo '--- every payable still carrying a balance ---'
SELECT cp.payable_ref, cp.creditor_name,
       (cp.principal_ngn + cp.markup_ngn) - COALESCE(SUM(ps.amount_ngn), 0) AS balance_ngn
  FROM corporate_payables cp
  LEFT JOIN payable_settlements ps ON ps.corporate_payable_id = cp.id
 GROUP BY cp.id, cp.payable_ref, cp.creditor_name, cp.principal_ngn, cp.markup_ngn
HAVING (cp.principal_ngn + cp.markup_ngn) - COALESCE(SUM(ps.amount_ngn), 0) <> 0
 ORDER BY 3 DESC;

COMMIT;
