-- ============================================================================
--  0026 — HR, CASUAL PIECE-RATE LABOUR & STATUTORY PAYROLL PORTAL
--  ---------------------------------------------------------------------------
--  ADDITIVE ONLY. Nothing existing is removed, renamed or rewritten. This
--  migration:
--
--    1. adds 'HR_MANAGER' to the Role enum (the 3rd additive role extension,
--       after FARM_MANAGER in 0015 and ACCOUNTANT in 0022);
--    2. creates the 19 HR / payroll enums and 19 HR / payroll tables;
--    3. attaches DB-layer integrity constraints to the three money tables the
--       spec names — `payslips`, `staff_loans`, `piece_rate_work_sheets` —
--       plus non-negative guards on the rest;
--    4. attaches the existing `enforce_open_fiscal_period` trigger (from 0021)
--       to the four dated payroll/loan/piece-rate tables: `payroll_runs`,
--       `piece_rate_work_sheets`, `staff_loan_repayments`,
--       `payroll_statutory_remittances`;
--    5. seeds the HR chart-of-accounts block (1340/2330/2340/2350/2360/6230)
--       and the current-law Nigerian statutory parameter set with its six
--       PAYE bands, editable later by CFO/DIRECTOR through the portal.
--
--  Rollback: the new tables are self-contained (FKs point OUT to users /
--  gl_accounts / journal_entries / farm_sites / employees). Drop them in
--  dependency order; nothing else in the schema references them.
-- ============================================================================

-- ---------------------------------------------------------------------------
--  1. Role — HR_MANAGER
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'Role' AND e.enumlabel = 'HR_MANAGER'
  ) THEN
    ALTER TYPE "Role" ADD VALUE 'HR_MANAGER';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
--  2. The 19 HR / payroll enums
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EmploymentType') THEN
    CREATE TYPE "EmploymentType" AS ENUM ('FULL_TIME','PART_TIME','CASUAL_PIECE_RATE','CONTRACT','INTERN','NATIONAL_SERVICE');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EmploymentStatus') THEN
    CREATE TYPE "EmploymentStatus" AS ENUM ('ACTIVE','PROBATION','SUSPENDED','ON_LEAVE','TERMINATED','RESIGNED','RETIRED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'LaborCostBucket') THEN
    CREATE TYPE "LaborCostBucket" AS ENUM ('DIRECT_FACTORY','EXPORT_LOGISTICS','POULTRY_OPERATIONS','BIOLOGICAL_ASSET','ADMINISTRATIVE','SELLING_DISTRIBUTION');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'RequisitionStatus') THEN
    CREATE TYPE "RequisitionStatus" AS ENUM ('DRAFT','SUBMITTED','HR_REVIEW','APPROVED','REJECTED','FILLED','CANCELLED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'CandidateStage') THEN
    CREATE TYPE "CandidateStage" AS ENUM ('APPLIED','SCREENING','INTERVIEW','OFFER','HIRED','REJECTED','WITHDRAWN');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'AttendanceStatus') THEN
    CREATE TYPE "AttendanceStatus" AS ENUM ('PRESENT','ABSENT','LATE','HALF_DAY','LEAVE','HOLIDAY','REST_DAY');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PieceRateTaskType') THEN
    CREATE TYPE "PieceRateTaskType" AS ENUM ('MILLING_CLEANING','SORTING_GRADING','BAGGING_LOADING','DISPATCH_HANDLING','FARM_HANDLING','REPAIR_MAINTENANCE','OTHER');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'LeaveRequestStatus') THEN
    CREATE TYPE "LeaveRequestStatus" AS ENUM ('DRAFT','SUBMITTED','HOD_REVIEW','HR_REVIEW','APPROVED','REJECTED','CANCELLED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'LoanOrAdvanceType') THEN
    CREATE TYPE "LoanOrAdvanceType" AS ENUM ('SALARY_ADVANCE','STAFF_LOAN','EMERGENCY_LOAN','EQUIPMENT_ADVANCE');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'StaffLoanStatus') THEN
    CREATE TYPE "StaffLoanStatus" AS ENUM ('PENDING','APPROVED','DISBURSED','REPAYING','SETTLED','REJECTED','WRITTEN_OFF');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PayrollRunStatus') THEN
    CREATE TYPE "PayrollRunStatus" AS ENUM ('DRAFT','COMPUTED','HR_APPROVED','FINANCE_APPROVED','PAID','CLOSED','REJECTED','CANCELLED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PaymentChannel') THEN
    CREATE TYPE "PaymentChannel" AS ENUM ('BANK_TRANSFER','CASH','CHEQUE','MOBILE_MONEY');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'DisciplinaryStatus') THEN
    CREATE TYPE "DisciplinaryStatus" AS ENUM ('OPEN','INVESTIGATING','HEARING','DECIDED','APPEALED','CLOSED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'OffboardingReason') THEN
    CREATE TYPE "OffboardingReason" AS ENUM ('RESIGNATION','TERMINATION','RETIREMENT','REDUNDANCY','END_OF_CONTRACT','DISMISSAL','DEATH');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'OffboardingStatus') THEN
    CREATE TYPE "OffboardingStatus" AS ENUM ('INITIATED','CLEARANCE','FINAL_SETTLEMENT','APPROVED','COMPLETED','CANCELLED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'StatutoryRemittanceType') THEN
    CREATE TYPE "StatutoryRemittanceType" AS ENUM ('PAYE','PENSION','NHF','NSITF','ITF');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
--  3. Employee master — DECOUPLED from users (user_id is NULLABLE)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.employees (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_ref varchar(40) NOT NULL,
  user_id uuid,
  full_name varchar(160) NOT NULL,
  email varchar(160),
  phone varchar(40),
  division "BusinessDivision" NOT NULL DEFAULT 'CORPORATE_HQ',
  farm_site_id uuid,
  department varchar(120),
  job_title varchar(160) NOT NULL,
  employment_type "EmploymentType" NOT NULL,
  employment_status "EmploymentStatus" NOT NULL DEFAULT 'ACTIVE',
  hired_at date NOT NULL,
  confirmed_at date,
  terminated_at date,
  labor_cost_bucket "LaborCostBucket" NOT NULL,
  base_salary_ngn numeric(20,2) NOT NULL DEFAULT 0,
  housing_allowance_ngn numeric(20,2) NOT NULL DEFAULT 0,
  transport_allowance_ngn numeric(20,2) NOT NULL DEFAULT 0,
  other_allowances_ngn numeric(20,2) NOT NULL DEFAULT 0,
  standard_hours_per_day numeric(6,2) NOT NULL DEFAULT 8,
  piece_rate_unit_rate numeric(18,4),
  payment_channel "PaymentChannel" NOT NULL DEFAULT 'BANK_TRANSFER',
  bank_name varchar(120),
  bank_account_name varchar(160),
  bank_account_number varchar(40),
  nin varchar(40),
  bvn varchar(40),
  tin varchar(40),
  pension_rsa_pin varchar(40),
  pension_pfa varchar(160),
  nhf_number varchar(40),
  is_pension_exempt boolean NOT NULL DEFAULT false,
  is_nhf_exempt boolean NOT NULL DEFAULT false,
  date_of_birth date,
  gender varchar(20),
  address text,
  next_of_kin_name varchar(160),
  next_of_kin_phone varchar(40),
  notes text,
  created_by_id uuid NOT NULL,
  updated_by_id uuid,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT employees_pkey PRIMARY KEY (id),
  CONSTRAINT employees_employee_ref_key UNIQUE (employee_ref),
  CONSTRAINT employees_user_id_key UNIQUE (user_id),
  CONSTRAINT employees_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT employees_farm_site_id_fkey FOREIGN KEY (farm_site_id) REFERENCES public.farm_sites(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT employees_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT employees_updated_by_id_fkey FOREIGN KEY (updated_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT chk_employee_salary_nonneg CHECK (
    base_salary_ngn >= 0 AND housing_allowance_ngn >= 0 AND transport_allowance_ngn >= 0
    AND other_allowances_ngn >= 0 AND (piece_rate_unit_rate IS NULL OR piece_rate_unit_rate >= 0)
  ),
  CONSTRAINT chk_employee_standard_hours CHECK (standard_hours_per_day > 0)
);
CREATE INDEX IF NOT EXISTS employees_division_employment_status_idx ON public.employees (division, employment_status);
CREATE INDEX IF NOT EXISTS employees_farm_site_id_employment_status_idx ON public.employees (farm_site_id, employment_status);
CREATE INDEX IF NOT EXISTS employees_labor_cost_bucket_idx ON public.employees (labor_cost_bucket);
CREATE INDEX IF NOT EXISTS employees_full_name_idx ON public.employees (full_name);

CREATE TABLE IF NOT EXISTS public.employee_guarantors (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL,
  name varchar(160) NOT NULL,
  relationship varchar(80) NOT NULL,
  phone varchar(40) NOT NULL,
  address text NOT NULL,
  occupation varchar(120),
  id_type varchar(40),
  id_number varchar(60),
  verified_at timestamptz(6),
  verified_by_id uuid,
  created_by_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT employee_guarantors_pkey PRIMARY KEY (id),
  CONSTRAINT employee_guarantors_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT employee_guarantors_verified_by_id_fkey FOREIGN KEY (verified_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT employee_guarantors_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS employee_guarantors_employee_id_idx ON public.employee_guarantors (employee_id);

CREATE TABLE IF NOT EXISTS public.employee_kyc_documents (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL,
  document_type varchar(80) NOT NULL,
  document_label varchar(160),
  document_number varchar(80),
  issued_at date,
  expires_at date,
  file_url varchar(500),
  verified_at timestamptz(6),
  verified_by_id uuid,
  created_by_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT employee_kyc_documents_pkey PRIMARY KEY (id),
  CONSTRAINT employee_kyc_documents_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT employee_kyc_documents_verified_by_id_fkey FOREIGN KEY (verified_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT employee_kyc_documents_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS employee_kyc_documents_employee_id_document_type_idx ON public.employee_kyc_documents (employee_id, document_type);

-- ---------------------------------------------------------------------------
--  4. Recruitment — requisitions and candidates
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.job_requisitions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  requisition_ref varchar(40) NOT NULL,
  title varchar(160) NOT NULL,
  division "BusinessDivision" NOT NULL DEFAULT 'CORPORATE_HQ',
  farm_site_id uuid,
  department varchar(120),
  employment_type "EmploymentType" NOT NULL,
  headcount integer NOT NULL DEFAULT 1,
  budgeted_salary_ngn numeric(20,2) NOT NULL,
  justification text NOT NULL,
  status "RequisitionStatus" NOT NULL DEFAULT 'DRAFT',
  required_by_date date,
  created_by_id uuid NOT NULL,
  submitted_at timestamptz(6),
  reviewed_by_id uuid,
  reviewed_at timestamptz(6),
  approved_by_id uuid,
  approved_at timestamptz(6),
  rejection_reason text,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT job_requisitions_pkey PRIMARY KEY (id),
  CONSTRAINT job_requisitions_requisition_ref_key UNIQUE (requisition_ref),
  CONSTRAINT job_requisitions_farm_site_id_fkey FOREIGN KEY (farm_site_id) REFERENCES public.farm_sites(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT job_requisitions_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT job_requisitions_reviewed_by_id_fkey FOREIGN KEY (reviewed_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT job_requisitions_approved_by_id_fkey FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT chk_requisition_headcount CHECK (headcount >= 1),
  CONSTRAINT chk_requisition_salary_nonneg CHECK (budgeted_salary_ngn >= 0)
);
CREATE INDEX IF NOT EXISTS job_requisitions_status_created_at_idx ON public.job_requisitions (status, created_at);
CREATE INDEX IF NOT EXISTS job_requisitions_division_status_idx ON public.job_requisitions (division, status);

CREATE TABLE IF NOT EXISTS public.job_candidates (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  candidate_ref varchar(40) NOT NULL,
  requisition_id uuid NOT NULL,
  full_name varchar(160) NOT NULL,
  email varchar(160),
  phone varchar(40),
  source varchar(80),
  stage "CandidateStage" NOT NULL DEFAULT 'APPLIED',
  interview_date date,
  interview_notes text,
  score numeric(5,2),
  offer_salary_ngn numeric(20,2),
  offer_letter_ref varchar(40),
  hired_employee_id uuid,
  created_by_id uuid NOT NULL,
  stage_changed_at timestamptz(6) NOT NULL DEFAULT now(),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT job_candidates_pkey PRIMARY KEY (id),
  CONSTRAINT job_candidates_candidate_ref_key UNIQUE (candidate_ref),
  CONSTRAINT job_candidates_requisition_id_fkey FOREIGN KEY (requisition_id) REFERENCES public.job_requisitions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT job_candidates_hired_employee_id_fkey FOREIGN KEY (hired_employee_id) REFERENCES public.employees(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT job_candidates_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT chk_candidate_offer_nonneg CHECK (offer_salary_ngn IS NULL OR offer_salary_ngn >= 0),
  CONSTRAINT chk_candidate_score CHECK (score IS NULL OR (score >= 0 AND score <= 100))
);
CREATE INDEX IF NOT EXISTS job_candidates_requisition_id_stage_idx ON public.job_candidates (requisition_id, stage);
CREATE INDEX IF NOT EXISTS job_candidates_stage_idx ON public.job_candidates (stage);

-- ---------------------------------------------------------------------------
--  5. Shift attendance
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shift_attendances (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL,
  attendance_date date NOT NULL,
  shift_code varchar(40) NOT NULL DEFAULT 'DAY',
  status "AttendanceStatus" NOT NULL DEFAULT 'PRESENT',
  clock_in_at timestamptz(6),
  clock_out_at timestamptz(6),
  hours_worked numeric(6,2) NOT NULL DEFAULT 0,
  overtime_hours numeric(6,2) NOT NULL DEFAULT 0,
  is_piece_rate boolean NOT NULL DEFAULT false,
  notes varchar(300),
  recorded_by_id uuid NOT NULL,
  approved_by_id uuid,
  approved_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT shift_attendances_pkey PRIMARY KEY (id),
  CONSTRAINT shift_attendances_employee_id_attendance_date_shift_code_key UNIQUE (employee_id, attendance_date, shift_code),
  CONSTRAINT shift_attendances_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT shift_attendances_recorded_by_id_fkey FOREIGN KEY (recorded_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT shift_attendances_approved_by_id_fkey FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT chk_attendance_hours CHECK (hours_worked >= 0 AND overtime_hours >= 0)
);
CREATE INDEX IF NOT EXISTS shift_attendances_attendance_date_status_idx ON public.shift_attendances (attendance_date, status);

-- ---------------------------------------------------------------------------
--  6. Piece-rate gang sheets (CHECK-constrained money table)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.piece_rate_work_sheets (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  sheet_ref varchar(40) NOT NULL,
  work_date date NOT NULL,
  division "BusinessDivision" NOT NULL DEFAULT 'AGRO_EXPORT',
  farm_site_id uuid,
  task_type "PieceRateTaskType" NOT NULL,
  description varchar(300) NOT NULL,
  gang_leader_id uuid,
  unit_label varchar(40) NOT NULL,
  total_units numeric(15,3) NOT NULL DEFAULT 0,
  total_amount_ngn numeric(20,2) NOT NULL DEFAULT 0,
  status "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
  payroll_run_id uuid,
  created_by_id uuid NOT NULL,
  approved_by_id uuid,
  approved_at timestamptz(6),
  rejection_reason text,
  journal_entry_id uuid,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT piece_rate_work_sheets_pkey PRIMARY KEY (id),
  CONSTRAINT piece_rate_work_sheets_sheet_ref_key UNIQUE (sheet_ref),
  CONSTRAINT piece_rate_work_sheets_farm_site_id_fkey FOREIGN KEY (farm_site_id) REFERENCES public.farm_sites(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT piece_rate_work_sheets_gang_leader_id_fkey FOREIGN KEY (gang_leader_id) REFERENCES public.employees(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT piece_rate_work_sheets_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT piece_rate_work_sheets_approved_by_id_fkey FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT piece_rate_work_sheets_journal_entry_id_fkey FOREIGN KEY (journal_entry_id) REFERENCES public.journal_entries(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT chk_piece_rate_sheet_nonneg CHECK (total_units >= 0 AND total_amount_ngn >= 0),
  CONSTRAINT chk_piece_rate_sheet_approver CHECK (
    status <> 'APPROVED' OR (approved_by_id IS NOT NULL AND approved_at IS NOT NULL)
  ),
  CONSTRAINT chk_piece_rate_sheet_maker_checker CHECK (
    approved_by_id IS NULL OR approved_by_id <> created_by_id
  )
);
CREATE INDEX IF NOT EXISTS piece_rate_work_sheets_work_date_status_idx ON public.piece_rate_work_sheets (work_date, status);
CREATE INDEX IF NOT EXISTS piece_rate_work_sheets_division_status_idx ON public.piece_rate_work_sheets (division, status);
CREATE INDEX IF NOT EXISTS piece_rate_work_sheets_payroll_run_id_idx ON public.piece_rate_work_sheets (payroll_run_id);

CREATE TABLE IF NOT EXISTS public.piece_rate_work_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  work_sheet_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  units_completed numeric(15,3) NOT NULL DEFAULT 0,
  unit_rate numeric(18,4) NOT NULL DEFAULT 0,
  line_amount_ngn numeric(20,2) NOT NULL DEFAULT 0,
  notes varchar(300),
  CONSTRAINT piece_rate_work_lines_pkey PRIMARY KEY (id),
  CONSTRAINT piece_rate_work_lines_work_sheet_id_fkey FOREIGN KEY (work_sheet_id) REFERENCES public.piece_rate_work_sheets(id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT piece_rate_work_lines_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT chk_piece_rate_line_nonneg CHECK (units_completed >= 0 AND unit_rate >= 0 AND line_amount_ngn >= 0)
);
CREATE INDEX IF NOT EXISTS piece_rate_work_lines_work_sheet_id_idx ON public.piece_rate_work_lines (work_sheet_id);
CREATE INDEX IF NOT EXISTS piece_rate_work_lines_employee_id_idx ON public.piece_rate_work_lines (employee_id);

-- ---------------------------------------------------------------------------
--  7. Leave & relief handover
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.leave_requests (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  leave_ref varchar(40) NOT NULL,
  employee_id uuid NOT NULL,
  leave_type varchar(60) NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  days_requested numeric(6,2) NOT NULL DEFAULT 0,
  reason text NOT NULL,
  status "LeaveRequestStatus" NOT NULL DEFAULT 'DRAFT',
  relief_employee_id uuid,
  handover_notes text,
  hod_reviewed_by_id uuid,
  hod_reviewed_at timestamptz(6),
  hr_reviewed_by_id uuid,
  hr_reviewed_at timestamptz(6),
  approved_by_id uuid,
  approved_at timestamptz(6),
  rejection_reason text,
  created_by_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT leave_requests_pkey PRIMARY KEY (id),
  CONSTRAINT leave_requests_leave_ref_key UNIQUE (leave_ref),
  CONSTRAINT leave_requests_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT leave_requests_relief_employee_id_fkey FOREIGN KEY (relief_employee_id) REFERENCES public.employees(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT leave_requests_hod_reviewed_by_id_fkey FOREIGN KEY (hod_reviewed_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT leave_requests_hr_reviewed_by_id_fkey FOREIGN KEY (hr_reviewed_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT leave_requests_approved_by_id_fkey FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT leave_requests_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT chk_leave_bounds CHECK (end_date >= start_date),
  CONSTRAINT chk_leave_days CHECK (days_requested >= 0)
);
CREATE INDEX IF NOT EXISTS leave_requests_employee_id_status_idx ON public.leave_requests (employee_id, status);
CREATE INDEX IF NOT EXISTS leave_requests_status_start_date_idx ON public.leave_requests (status, start_date);

-- ---------------------------------------------------------------------------
--  8. Staff loans & advances (CHECK-constrained money table)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.staff_loans (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  loan_ref varchar(40) NOT NULL,
  employee_id uuid NOT NULL,
  loan_type "LoanOrAdvanceType" NOT NULL,
  purpose text NOT NULL,
  principal_ngn numeric(20,2) NOT NULL,
  interest_rate_pct numeric(6,2) NOT NULL DEFAULT 0,
  tenor_months integer NOT NULL,
  monthly_deduction_ngn numeric(20,2) NOT NULL,
  amount_disbursed_ngn numeric(20,2) NOT NULL DEFAULT 0,
  amount_repaid_ngn numeric(20,2) NOT NULL DEFAULT 0,
  outstanding_ngn numeric(20,2) NOT NULL DEFAULT 0,
  status "StaffLoanStatus" NOT NULL DEFAULT 'PENDING',
  requested_at timestamptz(6) NOT NULL DEFAULT now(),
  approved_by_id uuid,
  approved_at timestamptz(6),
  finance_approved_by_id uuid,
  finance_approved_at timestamptz(6),
  disbursed_at timestamptz(6),
  disbursement_ref varchar(80),
  journal_entry_id uuid,
  rejection_reason text,
  created_by_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT staff_loans_pkey PRIMARY KEY (id),
  CONSTRAINT staff_loans_loan_ref_key UNIQUE (loan_ref),
  CONSTRAINT staff_loans_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT staff_loans_approved_by_id_fkey FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT staff_loans_finance_approved_by_id_fkey FOREIGN KEY (finance_approved_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT staff_loans_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT staff_loans_journal_entry_id_fkey FOREIGN KEY (journal_entry_id) REFERENCES public.journal_entries(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT chk_staff_loan_principal CHECK (principal_ngn > 0),
  CONSTRAINT chk_staff_loan_rates CHECK (interest_rate_pct >= 0 AND tenor_months >= 1 AND monthly_deduction_ngn >= 0),
  CONSTRAINT chk_staff_loan_nonneg CHECK (amount_disbursed_ngn >= 0 AND amount_repaid_ngn >= 0 AND outstanding_ngn >= 0),
  CONSTRAINT chk_staff_loan_outstanding CHECK (outstanding_ngn <= principal_ngn),
  CONSTRAINT chk_staff_loan_repaid_le_principal CHECK (amount_repaid_ngn <= principal_ngn),
  -- Maker-checker on the disbursement signature: the FINANCE approver who
  -- releases the cash is never the creator and never the HR approver.
  CONSTRAINT chk_staff_loan_maker_checker CHECK (
    (finance_approved_by_id IS NULL OR finance_approved_by_id <> created_by_id)
    AND (finance_approved_by_id IS NULL OR approved_by_id IS NULL OR finance_approved_by_id <> approved_by_id)
  )
);
CREATE INDEX IF NOT EXISTS staff_loans_employee_id_status_idx ON public.staff_loans (employee_id, status);
CREATE INDEX IF NOT EXISTS staff_loans_status_idx ON public.staff_loans (status);

CREATE TABLE IF NOT EXISTS public.staff_loan_repayments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  repayment_ref varchar(40) NOT NULL,
  loan_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  repayment_date date NOT NULL,
  amount_ngn numeric(20,2) NOT NULL,
  source varchar(20) NOT NULL DEFAULT 'PAYROLL',
  payroll_run_id uuid,
  payslip_id uuid,
  journal_entry_id uuid,
  notes varchar(300),
  recorded_by_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT staff_loan_repayments_pkey PRIMARY KEY (id),
  CONSTRAINT staff_loan_repayments_repayment_ref_key UNIQUE (repayment_ref),
  CONSTRAINT staff_loan_repayments_loan_id_fkey FOREIGN KEY (loan_id) REFERENCES public.staff_loans(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT staff_loan_repayments_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT staff_loan_repayments_recorded_by_id_fkey FOREIGN KEY (recorded_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT staff_loan_repayments_journal_entry_id_fkey FOREIGN KEY (journal_entry_id) REFERENCES public.journal_entries(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT chk_loan_repayment_amount CHECK (amount_ngn > 0)
);
CREATE INDEX IF NOT EXISTS staff_loan_repayments_loan_id_repayment_date_idx ON public.staff_loan_repayments (loan_id, repayment_date);
CREATE INDEX IF NOT EXISTS staff_loan_repayments_employee_id_idx ON public.staff_loan_repayments (employee_id);

-- ---------------------------------------------------------------------------
--  9. Statutory parameters — table-driven, CFO/DIRECTOR editable
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payroll_statutory_configs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name varchar(120) NOT NULL,
  effective_from date NOT NULL,
  effective_to date,
  pension_employee_rate_pct numeric(6,2) NOT NULL DEFAULT 8,
  pension_employer_rate_pct numeric(6,2) NOT NULL DEFAULT 10,
  nhf_rate_pct numeric(6,2) NOT NULL DEFAULT 2.5,
  nsitf_rate_pct numeric(6,2) NOT NULL DEFAULT 1,
  itf_rate_pct numeric(6,2) NOT NULL DEFAULT 1,
  rent_relief_rate_pct numeric(6,2) NOT NULL DEFAULT 20,
  rent_relief_cap_annual_ngn numeric(20,2) NOT NULL DEFAULT 500000,
  minimum_wage_ngn numeric(20,2) NOT NULL DEFAULT 70000,
  is_active boolean NOT NULL DEFAULT true,
  notes text,
  created_by_id uuid NOT NULL,
  updated_by_id uuid,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT payroll_statutory_configs_pkey PRIMARY KEY (id),
  CONSTRAINT payroll_statutory_configs_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT payroll_statutory_configs_updated_by_id_fkey FOREIGN KEY (updated_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT chk_statutory_rates CHECK (
    pension_employee_rate_pct >= 0 AND pension_employer_rate_pct >= 0
    AND nhf_rate_pct >= 0 AND nsitf_rate_pct >= 0 AND itf_rate_pct >= 0
    AND rent_relief_rate_pct >= 0 AND rent_relief_cap_annual_ngn >= 0
  ),
  CONSTRAINT chk_statutory_period CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX IF NOT EXISTS payroll_statutory_configs_is_active_effective_from_idx ON public.payroll_statutory_configs (is_active, effective_from);

CREATE TABLE IF NOT EXISTS public.paye_tax_bands (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  config_id uuid NOT NULL,
  band_order integer NOT NULL,
  lower_bound_annual_ngn numeric(20,2) NOT NULL,
  upper_bound_annual_ngn numeric(20,2),
  rate_pct numeric(6,2) NOT NULL,
  description varchar(160),
  CONSTRAINT paye_tax_bands_pkey PRIMARY KEY (id),
  CONSTRAINT paye_tax_bands_config_id_fkey FOREIGN KEY (config_id) REFERENCES public.payroll_statutory_configs(id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT paye_tax_bands_config_id_band_order_key UNIQUE (config_id, band_order),
  CONSTRAINT chk_paye_band_bounds CHECK (
    upper_bound_annual_ngn IS NULL OR upper_bound_annual_ngn > lower_bound_annual_ngn
  ),
  CONSTRAINT chk_paye_band_rate CHECK (rate_pct >= 0 AND rate_pct <= 100)
);
CREATE INDEX IF NOT EXISTS paye_tax_bands_config_id_idx ON public.paye_tax_bands (config_id);

-- ---------------------------------------------------------------------------
-- 10. Payroll runs, payslips (CHECK-constrained), statutory remittances
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payroll_runs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  run_ref varchar(40) NOT NULL,
  payroll_month varchar(7) NOT NULL,
  division "BusinessDivision",
  period_start date NOT NULL,
  period_end date NOT NULL,
  status "PayrollRunStatus" NOT NULL DEFAULT 'DRAFT',
  statutory_config_id uuid NOT NULL,
  employee_count integer NOT NULL DEFAULT 0,
  gross_pay_ngn numeric(20,2) NOT NULL DEFAULT 0,
  taxable_pay_ngn numeric(20,2) NOT NULL DEFAULT 0,
  paye_ngn numeric(20,2) NOT NULL DEFAULT 0,
  pension_employee_ngn numeric(20,2) NOT NULL DEFAULT 0,
  pension_employer_ngn numeric(20,2) NOT NULL DEFAULT 0,
  nhf_ngn numeric(20,2) NOT NULL DEFAULT 0,
  nsitf_ngn numeric(20,2) NOT NULL DEFAULT 0,
  itf_ngn numeric(20,2) NOT NULL DEFAULT 0,
  loan_deductions_ngn numeric(20,2) NOT NULL DEFAULT 0,
  other_deductions_ngn numeric(20,2) NOT NULL DEFAULT 0,
  total_deductions_ngn numeric(20,2) NOT NULL DEFAULT 0,
  net_pay_ngn numeric(20,2) NOT NULL DEFAULT 0,
  employer_cost_ngn numeric(20,2) NOT NULL DEFAULT 0,
  created_by_id uuid NOT NULL,
  computed_at timestamptz(6),
  hr_approved_by_id uuid,
  hr_approved_at timestamptz(6),
  finance_approved_by_id uuid,
  finance_approved_at timestamptz(6),
  paid_at timestamptz(6),
  paid_by_id uuid,
  payment_reference varchar(80),
  journal_entry_id uuid,
  rejection_reason text,
  notes text,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT payroll_runs_pkey PRIMARY KEY (id),
  CONSTRAINT payroll_runs_run_ref_key UNIQUE (run_ref),
  CONSTRAINT payroll_runs_statutory_config_id_fkey FOREIGN KEY (statutory_config_id) REFERENCES public.payroll_statutory_configs(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT payroll_runs_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT payroll_runs_hr_approved_by_id_fkey FOREIGN KEY (hr_approved_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT payroll_runs_finance_approved_by_id_fkey FOREIGN KEY (finance_approved_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT payroll_runs_paid_by_id_fkey FOREIGN KEY (paid_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT payroll_runs_journal_entry_id_fkey FOREIGN KEY (journal_entry_id) REFERENCES public.journal_entries(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT chk_payroll_run_period CHECK (period_end >= period_start),
  CONSTRAINT chk_payroll_run_nonneg CHECK (
    gross_pay_ngn >= 0 AND taxable_pay_ngn >= 0 AND paye_ngn >= 0
    AND pension_employee_ngn >= 0 AND pension_employer_ngn >= 0
    AND nhf_ngn >= 0 AND nsitf_ngn >= 0 AND itf_ngn >= 0
    AND loan_deductions_ngn >= 0 AND other_deductions_ngn >= 0
    AND total_deductions_ngn >= 0 AND net_pay_ngn >= 0 AND employer_cost_ngn >= 0
  ),
  CONSTRAINT chk_payroll_run_net CHECK (net_pay_ngn = gross_pay_ngn - total_deductions_ngn),
  -- Maker-checker on the MONEY signature only. The run is prepared AND
  -- HR-signed by the HR desk (the same officer may do both — that is the
  -- preparation step). FINANCE_APPROVED is the control: it must be a second
  -- person, and never the person who raised the run or signed it for HR.
  CONSTRAINT chk_payroll_run_maker_checker CHECK (
    (finance_approved_by_id IS NULL OR finance_approved_by_id <> created_by_id)
    AND (finance_approved_by_id IS NULL OR hr_approved_by_id IS NULL OR finance_approved_by_id <> hr_approved_by_id)
  )
);
CREATE INDEX IF NOT EXISTS payroll_runs_status_payroll_month_idx ON public.payroll_runs (status, payroll_month);
CREATE INDEX IF NOT EXISTS payroll_runs_payroll_month_division_idx ON public.payroll_runs (payroll_month, division);

CREATE TABLE IF NOT EXISTS public.payslips (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  payslip_ref varchar(40) NOT NULL,
  payroll_run_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  basic_ngn numeric(20,2) NOT NULL DEFAULT 0,
  housing_ngn numeric(20,2) NOT NULL DEFAULT 0,
  transport_ngn numeric(20,2) NOT NULL DEFAULT 0,
  other_allowances_ngn numeric(20,2) NOT NULL DEFAULT 0,
  overtime_ngn numeric(20,2) NOT NULL DEFAULT 0,
  piece_rate_ngn numeric(20,2) NOT NULL DEFAULT 0,
  gross_ngn numeric(20,2) NOT NULL DEFAULT 0,
  taxable_ngn numeric(20,2) NOT NULL DEFAULT 0,
  paye_ngn numeric(20,2) NOT NULL DEFAULT 0,
  pension_employee_ngn numeric(20,2) NOT NULL DEFAULT 0,
  pension_employer_ngn numeric(20,2) NOT NULL DEFAULT 0,
  nhf_ngn numeric(20,2) NOT NULL DEFAULT 0,
  loan_repayment_ngn numeric(20,2) NOT NULL DEFAULT 0,
  other_deductions_ngn numeric(20,2) NOT NULL DEFAULT 0,
  total_deductions_ngn numeric(20,2) NOT NULL DEFAULT 0,
  net_pay_ngn numeric(20,2) NOT NULL DEFAULT 0,
  employer_cost_ngn numeric(20,2) NOT NULL DEFAULT 0,
  labor_cost_bucket "LaborCostBucket" NOT NULL,
  gl_code varchar(20) NOT NULL,
  payment_channel "PaymentChannel" NOT NULL,
  days_worked numeric(6,2) NOT NULL DEFAULT 0,
  status "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT payslips_pkey PRIMARY KEY (id),
  CONSTRAINT payslips_payslip_ref_key UNIQUE (payslip_ref),
  CONSTRAINT payslips_payroll_run_id_employee_id_key UNIQUE (payroll_run_id, employee_id),
  CONSTRAINT payslips_payroll_run_id_fkey FOREIGN KEY (payroll_run_id) REFERENCES public.payroll_runs(id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT payslips_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT chk_payslip_nonneg CHECK (
    basic_ngn >= 0 AND housing_ngn >= 0 AND transport_ngn >= 0
    AND other_allowances_ngn >= 0 AND overtime_ngn >= 0 AND piece_rate_ngn >= 0
    AND gross_ngn >= 0 AND taxable_ngn >= 0 AND paye_ngn >= 0
    AND pension_employee_ngn >= 0 AND pension_employer_ngn >= 0 AND nhf_ngn >= 0
    AND loan_repayment_ngn >= 0 AND other_deductions_ngn >= 0
    AND total_deductions_ngn >= 0 AND net_pay_ngn >= 0 AND employer_cost_ngn >= 0
  ),
  CONSTRAINT chk_payslip_gross CHECK (
    gross_ngn = basic_ngn + housing_ngn + transport_ngn + other_allowances_ngn + overtime_ngn + piece_rate_ngn
  ),
  CONSTRAINT chk_payslip_deductions CHECK (
    total_deductions_ngn = paye_ngn + pension_employee_ngn + nhf_ngn + loan_repayment_ngn + other_deductions_ngn
  ),
  CONSTRAINT chk_payslip_net CHECK (net_pay_ngn = gross_ngn - total_deductions_ngn),
  CONSTRAINT chk_payslip_taxable_le_gross CHECK (taxable_ngn <= gross_ngn),
  CONSTRAINT chk_payslip_employer_cost CHECK (employer_cost_ngn = gross_ngn + pension_employer_ngn)
);
CREATE INDEX IF NOT EXISTS payslips_employee_id_idx ON public.payslips (employee_id);

CREATE TABLE IF NOT EXISTS public.payroll_statutory_remittances (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  remittance_ref varchar(40) NOT NULL,
  remittance_type "StatutoryRemittanceType" NOT NULL,
  agency varchar(120) NOT NULL,
  period_month varchar(7) NOT NULL,
  amount_ngn numeric(20,2) NOT NULL,
  payroll_run_id uuid,
  due_date date NOT NULL,
  remittance_date date,
  status "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
  payment_reference varchar(80),
  journal_entry_id uuid,
  notes text,
  created_by_id uuid NOT NULL,
  approved_by_id uuid,
  approved_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT payroll_statutory_remittances_pkey PRIMARY KEY (id),
  CONSTRAINT payroll_statutory_remittances_remittance_ref_key UNIQUE (remittance_ref),
  CONSTRAINT payroll_statutory_remittances_payroll_run_id_fkey FOREIGN KEY (payroll_run_id) REFERENCES public.payroll_runs(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT payroll_statutory_remittances_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT payroll_statutory_remittances_approved_by_id_fkey FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT payroll_statutory_remittances_journal_entry_id_fkey FOREIGN KEY (journal_entry_id) REFERENCES public.journal_entries(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT chk_remittance_amount CHECK (amount_ngn > 0),
  CONSTRAINT chk_remittance_approver CHECK (
    status <> 'APPROVED' OR (approved_by_id IS NOT NULL AND approved_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS payroll_statutory_remittances_type_month_idx ON public.payroll_statutory_remittances (remittance_type, period_month);
CREATE INDEX IF NOT EXISTS payroll_statutory_remittances_status_due_date_idx ON public.payroll_statutory_remittances (status, due_date);

-- ---------------------------------------------------------------------------
-- 11. Performance, discipline, offboarding
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.performance_appraisals (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL,
  period_label varchar(40) NOT NULL,
  appraisal_date date NOT NULL,
  reviewer_id uuid NOT NULL,
  score numeric(5,2) NOT NULL DEFAULT 0,
  rating varchar(40),
  strengths text,
  improvement_areas text,
  goals text,
  employee_comment text,
  created_by_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT performance_appraisals_pkey PRIMARY KEY (id),
  CONSTRAINT performance_appraisals_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT performance_appraisals_reviewer_id_fkey FOREIGN KEY (reviewer_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT performance_appraisals_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT chk_appraisal_score CHECK (score >= 0 AND score <= 100)
);
CREATE INDEX IF NOT EXISTS performance_appraisals_employee_id_appraisal_date_idx ON public.performance_appraisals (employee_id, appraisal_date);

CREATE TABLE IF NOT EXISTS public.disciplinary_cases (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  case_ref varchar(40) NOT NULL,
  employee_id uuid NOT NULL,
  incident_date date NOT NULL,
  category varchar(80) NOT NULL,
  description text NOT NULL,
  status "DisciplinaryStatus" NOT NULL DEFAULT 'OPEN',
  hearing_date date,
  sanction varchar(200),
  decision text,
  decided_by_id uuid,
  decided_at timestamptz(6),
  closed_at timestamptz(6),
  created_by_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT disciplinary_cases_pkey PRIMARY KEY (id),
  CONSTRAINT disciplinary_cases_case_ref_key UNIQUE (case_ref),
  CONSTRAINT disciplinary_cases_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT disciplinary_cases_decided_by_id_fkey FOREIGN KEY (decided_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT disciplinary_cases_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS disciplinary_cases_employee_id_status_idx ON public.disciplinary_cases (employee_id, status);

CREATE TABLE IF NOT EXISTS public.offboarding_cases (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offboarding_ref varchar(40) NOT NULL,
  employee_id uuid NOT NULL,
  reason "OffboardingReason" NOT NULL,
  status "OffboardingStatus" NOT NULL DEFAULT 'INITIATED',
  notice_date date NOT NULL,
  last_working_day date NOT NULL,
  clearance_notes text,
  terminal_settlement_ngn numeric(20,2) NOT NULL DEFAULT 0,
  settlement_notes text,
  approved_by_id uuid,
  approved_at timestamptz(6),
  finance_approved_by_id uuid,
  finance_approved_at timestamptz(6),
  completed_at timestamptz(6),
  session_revoked boolean NOT NULL DEFAULT false,
  journal_entry_id uuid,
  created_by_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT offboarding_cases_pkey PRIMARY KEY (id),
  CONSTRAINT offboarding_cases_offboarding_ref_key UNIQUE (offboarding_ref),
  CONSTRAINT offboarding_cases_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT offboarding_cases_approved_by_id_fkey FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT offboarding_cases_finance_approved_by_id_fkey FOREIGN KEY (finance_approved_by_id) REFERENCES public.users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT offboarding_cases_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT offboarding_cases_journal_entry_id_fkey FOREIGN KEY (journal_entry_id) REFERENCES public.journal_entries(id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT chk_offboarding_dates CHECK (last_working_day >= notice_date),
  CONSTRAINT chk_offboarding_settlement CHECK (terminal_settlement_ngn >= 0),
  CONSTRAINT chk_offboarding_maker_checker CHECK (
    finance_approved_by_id IS NULL OR finance_approved_by_id <> created_by_id
  )
);
CREATE INDEX IF NOT EXISTS offboarding_cases_employee_id_status_idx ON public.offboarding_cases (employee_id, status);
CREATE INDEX IF NOT EXISTS offboarding_cases_status_last_working_day_idx ON public.offboarding_cases (status, last_working_day);

-- ---------------------------------------------------------------------------
-- 12. Deferred FKs for the cycles created above (payroll <-> piece-rate)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'piece_rate_work_sheets_payroll_run_id_fkey') THEN
    ALTER TABLE public.piece_rate_work_sheets
      ADD CONSTRAINT piece_rate_work_sheets_payroll_run_id_fkey
      FOREIGN KEY (payroll_run_id) REFERENCES public.payroll_runs(id) ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'staff_loan_repayments_payroll_run_id_fkey') THEN
    ALTER TABLE public.staff_loan_repayments
      ADD CONSTRAINT staff_loan_repayments_payroll_run_id_fkey
      FOREIGN KEY (payroll_run_id) REFERENCES public.payroll_runs(id) ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'staff_loan_repayments_payslip_id_fkey') THEN
    ALTER TABLE public.staff_loan_repayments
      ADD CONSTRAINT staff_loan_repayments_payslip_id_fkey
      FOREIGN KEY (payslip_id) REFERENCES public.payslips(id) ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS staff_loan_repayments_payroll_run_id_idx ON public.staff_loan_repayments (payroll_run_id);
CREATE INDEX IF NOT EXISTS staff_loan_repayments_payslip_id_idx ON public.staff_loan_repayments (payslip_id);

-- ---------------------------------------------------------------------------
-- 13. Fiscal-period cutoff — the existing 0021 trigger, four new tables
-- ---------------------------------------------------------------------------
--  Reuses `public.enforce_open_fiscal_period` exactly as migrations 0021/0022
--  did. A payroll run, piece-rate sheet, loan repayment or statutory
--  remittance dated inside a HARD_LOCKED (or non-overridden SOFT_CLOSED)
--  month is refused by PostgreSQL itself.
DROP TRIGGER IF EXISTS trg_payroll_runs_open_period ON public.payroll_runs;
CREATE TRIGGER trg_payroll_runs_open_period
  BEFORE INSERT OR UPDATE ON public.payroll_runs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('period_start', 'ANY');

DROP TRIGGER IF EXISTS trg_piece_rate_work_sheets_open_period ON public.piece_rate_work_sheets;
CREATE TRIGGER trg_piece_rate_work_sheets_open_period
  BEFORE INSERT OR UPDATE ON public.piece_rate_work_sheets
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('work_date', 'ANY');

DROP TRIGGER IF EXISTS trg_staff_loan_repayments_open_period ON public.staff_loan_repayments;
CREATE TRIGGER trg_staff_loan_repayments_open_period
  BEFORE INSERT OR UPDATE ON public.staff_loan_repayments
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('repayment_date', 'ANY');

DROP TRIGGER IF EXISTS trg_payroll_statutory_remittances_open_period ON public.payroll_statutory_remittances;
CREATE TRIGGER trg_payroll_statutory_remittances_open_period
  BEFORE INSERT OR UPDATE ON public.payroll_statutory_remittances
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('due_date', 'ANY');

-- ---------------------------------------------------------------------------
-- 14. Chart of accounts — the HR / payroll block
-- ---------------------------------------------------------------------------
--  1340 Staff Loans & Advances Receivable     (asset, new)
--  2330 PAYE & Pension Payable                (already seeded 0022)
--  2340 Pension Payable — PFA                 (new)
--  2350 NHF Payable                           (new)
--  2360 NSITF & ITF Payable                   (new)
--  6110 Administrative Staff Costs             (new)
--  6230 Selling, Distribution & Staff Welfare (new)
--
--  Together with the already-seeded 5210 (Salaries & Wages), 5120 (Freight &
--  Export Logistics), 5130 (Poultry COGS) and 1550 (Biological Assets), these
--  are exactly the six labour-cost bucket accounts in
--  `src/services/hr/hr-codes.ts → BUCKET_GL_CODE`: one bucket, one account.
INSERT INTO public.gl_accounts
  (id, account_code, name, account_type, division, is_active, normal_balance, cash_flow_section, detail_type, is_control_account, is_system_locked, created_at, updated_at)
VALUES
  (gen_random_uuid(), '1340', 'Staff Loans & Advances Receivable',  'ASSET',     'CORPORATE_HQ', TRUE, 'DEBIT',  'OPERATING', 'Other Current Asset', FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '2340', 'Pension Payable — PFA',              'LIABILITY', 'CORPORATE_HQ', TRUE, 'CREDIT', 'OPERATING', 'Payroll Liability',   FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '2350', 'NHF Payable',                        'LIABILITY', 'CORPORATE_HQ', TRUE, 'CREDIT', 'OPERATING', 'Payroll Liability',   FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '2360', 'NSITF & ITF Payable',                'LIABILITY', 'CORPORATE_HQ', TRUE, 'CREDIT', 'OPERATING', 'Payroll Liability',   FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '6110', 'Administrative Staff Costs',         'EXPENSE',   'CORPORATE_HQ', TRUE, 'DEBIT',  'OPERATING', 'Payroll Expense',     FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '6230', 'Selling, Distribution & Staff Welfare', 'EXPENSE', 'CORPORATE_HQ', TRUE, 'DEBIT', 'OPERATING', 'Payroll Expense',    FALSE, FALSE, now(), now())
ON CONFLICT (account_code) DO NOTHING;

UPDATE public.gl_accounts SET is_control_account = TRUE, is_system_locked = TRUE
 WHERE account_code = '1340';

-- 2330 is seeded in 0022; if this database predates that migration the seed
-- above has already run, so this is a defensive no-op insert.
INSERT INTO public.gl_accounts
  (id, account_code, name, account_type, division, is_active, normal_balance, cash_flow_section, detail_type, is_control_account, is_system_locked, created_at, updated_at)
SELECT gen_random_uuid(), '2330', 'PAYE & Pension Payable', 'LIABILITY', 'CORPORATE_HQ', TRUE, 'CREDIT', 'OPERATING', 'Payroll Liability', FALSE, FALSE, now(), now()
 WHERE NOT EXISTS (SELECT 1 FROM public.gl_accounts WHERE account_code = '2330')
ON CONFLICT (account_code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 15. Seed — the current-law Nigerian statutory parameter set
-- ---------------------------------------------------------------------------
--  Nigeria Tax Act 2025 (effective 1 Jan 2026): first ₦800,000 per annum is
--  exempt; the taxable remainder is banded 15 / 18 / 21 / 23 / 25 %.
--  Pension 8% employee / 10% employer; NHF 2.5%; NSITF 1%; ITF 1%.
--  Rent relief 20% of basic, capped at ₦500,000 per annum.
--
--  Seeded only when no statutory config exists yet — a CFO who has already
--  edited the parameters keeps their own rows.
DO $$
DECLARE
  v_config_id uuid;
  v_creator uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.payroll_statutory_configs) THEN
    RETURN;
  END IF;

  -- Attribute the seed to the first DIRECTOR (or the earliest user if none).
  SELECT id INTO v_creator FROM public.users WHERE role = 'DIRECTOR' ORDER BY created_at LIMIT 1;
  IF v_creator IS NULL THEN
    SELECT id INTO v_creator FROM public.users ORDER BY created_at LIMIT 1;
  END IF;
  IF v_creator IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.payroll_statutory_configs
    (id, name, effective_from, effective_to,
     pension_employee_rate_pct, pension_employer_rate_pct,
     nhf_rate_pct, nsitf_rate_pct, itf_rate_pct,
     rent_relief_rate_pct, rent_relief_cap_annual_ngn, minimum_wage_ngn,
     is_active, notes, created_by_id, created_at, updated_at)
  VALUES
    (gen_random_uuid(),
     'Nigeria Tax Act 2025 — effective 01 Jan 2026',
     '2026-01-01', NULL,
     8.00, 10.00,
     2.50, 1.00, 1.00,
     20.00, 500000.00, 70000.00,
     TRUE,
     'Seeded from the Nigeria Tax Act 2025 (effective 1 Jan 2026). PAYE first ₦800,000 per annum exempt; bands 15/18/21/23/25%. Pension 8/10 on basic+housing+transport; NHF 2.5%; NSITF 1%; ITF 1%; rent relief 20% of basic capped at ₦500,000/yr. Editable by CFO/DIRECTOR.',
     v_creator, now(), now())
  RETURNING id INTO v_config_id;

  INSERT INTO public.paye_tax_bands
    (id, config_id, band_order, lower_bound_annual_ngn, upper_bound_annual_ngn, rate_pct, description)
  VALUES
    (gen_random_uuid(), v_config_id, 1, 0.00,         800000.00,   0.00, 'First ₦800,000 per annum — exempt'),
    (gen_random_uuid(), v_config_id, 2, 800000.00,    3000000.00,  15.00, 'Next ₦2,200,000 at 15%'),
    (gen_random_uuid(), v_config_id, 3, 3000000.00,   12000000.00, 18.00, 'Next ₦9,000,000 at 18%'),
    (gen_random_uuid(), v_config_id, 4, 12000000.00,  25000000.00, 21.00, 'Next ₦13,000,000 at 21%'),
    (gen_random_uuid(), v_config_id, 5, 25000000.00,  50000000.00, 23.00, 'Next ₦25,000,000 at 23%'),
    (gen_random_uuid(), v_config_id, 6, 50000000.00,  NULL,        25.00, 'Above ₦50,000,000 at 25%');
END $$;

-- ---------------------------------------------------------------------------
-- 16. RLS — these tables hold salary, NIN, BVN and bank details
-- ---------------------------------------------------------------------------
ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_guarantors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_kyc_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payslips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_loans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_loan_repayments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_statutory_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.paye_tax_bands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_statutory_remittances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.offboarding_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.disciplinary_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.performance_appraisals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shift_attendances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.piece_rate_work_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.piece_rate_work_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_requisitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_candidates ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'employees','employee_guarantors','employee_kyc_documents',
    'job_requisitions','job_candidates','shift_attendances',
    'piece_rate_work_sheets','piece_rate_work_lines','leave_requests',
    'staff_loans','staff_loan_repayments','payroll_statutory_configs',
    'paye_tax_bands','payroll_runs','payslips','payroll_statutory_remittances',
    'performance_appraisals','disciplinary_cases','offboarding_cases'
  ]
  LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name = tbl) THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', tbl);
    END IF;
  END LOOP;
END $$;
