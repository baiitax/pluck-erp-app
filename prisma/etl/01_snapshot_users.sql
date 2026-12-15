-- Snapshot the curated ERP accounts before the ETL touches `users`.
-- The ETL derives roles from the legacy `employee_table.role` column, which
-- would re-grade mujahid.baita@pluckagro.com from CFO → HOD, and would replace
-- the working password hashes with bcrypt hashes of the legacy plaintext
-- passwords. Restore this snapshot immediately after `etl-mysql-to-pg.ts` so
-- the curated credentials and role assignments survive the migration.

DROP TABLE IF EXISTS etl_user_snapshot;
CREATE TABLE etl_user_snapshot AS
SELECT id, staff_code, full_name, email, phone, password_hash, role,
       is_active, must_change_password, created_at
  FROM users;

ALTER TABLE etl_user_snapshot ADD PRIMARY KEY (id);

-- Restore statement (run after the ETL):
--
--   UPDATE users u
--      SET full_name = s.full_name,
--          email = s.email,
--          phone = s.phone,
--          password_hash = s.password_hash,
--          role = s.role,
--          is_active = s.is_active,
--          must_change_password = s.must_change_password
--     FROM etl_user_snapshot s
--    WHERE u.id = s.id;
