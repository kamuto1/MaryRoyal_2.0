-- Migration: 001_initial_schema.sql
-- New Mary Royal School System - Complete Database Schema

-- Enable necessary extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================
-- PROFILES (extends Supabase auth.users)
-- ============================================================
CREATE TABLE profiles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID UNIQUE, -- links to auth.users if using Supabase Auth, nullable for local dev
  role TEXT NOT NULL CHECK (role IN ('developer','director','head_teacher','deputy','secretary','accountant','teacher','learner','parent')),
  full_name TEXT NOT NULL,
  username TEXT UNIQUE NOT NULL,
  phone TEXT,
  email TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','locked')),
  totp_secret TEXT, -- for 2FA
  totp_enabled BOOLEAN DEFAULT FALSE,
  failed_login_attempts INTEGER DEFAULT 0,
  locked_until TIMESTAMPTZ,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_profiles_role ON profiles(role);
CREATE INDEX idx_profiles_username ON profiles(username);
CREATE INDEX idx_profiles_status ON profiles(status);

-- ============================================================
-- CLASSES
-- ============================================================
CREATE TABLE classes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL UNIQUE,
  grade INTEGER,
  stream TEXT,
  class_teacher_id UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_classes_grade ON classes(grade);

-- ============================================================
-- SUBJECTS
-- ============================================================
CREATE TABLE subjects (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL UNIQUE,
  code TEXT UNIQUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- CLASS_SUBJECTS (assigns teachers to subjects per class)
-- ============================================================
CREATE TABLE class_subjects (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  teacher_id UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(class_id, subject_id)
);

CREATE INDEX idx_class_subjects_teacher ON class_subjects(teacher_id);
CREATE INDEX idx_class_subjects_class ON class_subjects(class_id);

-- ============================================================
-- LEARNERS
-- ============================================================
CREATE TABLE learners (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  admission_no TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  class_id UUID REFERENCES classes(id),
  dob DATE,
  gender TEXT CHECK (gender IN ('male','female','other')),
  photo_path TEXT,
  residence TEXT,
  medical_notes TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','transferred','graduated')),
  user_id UUID UNIQUE REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_learners_admission_no ON learners(admission_no);
CREATE INDEX idx_learners_class ON learners(class_id);
CREATE INDEX idx_learners_status ON learners(status);
CREATE INDEX idx_learners_user ON learners(user_id);

-- ============================================================
-- GUARDIANS
-- ============================================================
CREATE TABLE guardians (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  full_name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  relationship TEXT,
  id_number TEXT,
  occupation TEXT,
  user_id UUID UNIQUE REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- LEARNER_GUARDIANS (many-to-many)
-- ============================================================
CREATE TABLE learner_guardians (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  guardian_id UUID NOT NULL REFERENCES guardians(id) ON DELETE CASCADE,
  is_primary BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(learner_id, guardian_id)
);

CREATE INDEX idx_learner_guardians_learner ON learner_guardians(learner_id);
CREATE INDEX idx_learner_guardians_guardian ON learner_guardians(guardian_id);

-- ============================================================
-- ADMISSIONS
-- ============================================================
CREATE TABLE admissions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  learner_data JSONB NOT NULL, -- stores draft form data
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','rejected')),
  submitted_by UUID REFERENCES profiles(id),
  learner_id UUID REFERENCES learners(id), -- set when admission is approved/submitted
  photo_path TEXT,
  birth_cert_path TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_admissions_status ON admissions(status);

-- ============================================================
-- TIMETABLE_SLOTS
-- ============================================================
CREATE TABLE timetable_slots (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES subjects(id),
  teacher_id UUID REFERENCES profiles(id),
  day_of_week INTEGER NOT NULL CHECK (day_of_week BETWEEN 1 AND 5), -- Mon=1..Fri=5
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_timetable_class ON timetable_slots(class_id);
CREATE INDEX idx_timetable_teacher ON timetable_slots(teacher_id);
CREATE INDEX idx_timetable_day ON timetable_slots(day_of_week);

-- ============================================================
-- ATTENDANCE
-- ============================================================
CREATE TABLE attendance_registers (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  class_id UUID NOT NULL REFERENCES classes(id),
  date DATE NOT NULL,
  taken_by UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(class_id, date)
);

CREATE INDEX idx_attendance_registers_class ON attendance_registers(class_id);
CREATE INDEX idx_attendance_registers_date ON attendance_registers(date);

CREATE TABLE attendance_records (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  register_id UUID NOT NULL REFERENCES attendance_registers(id) ON DELETE CASCADE,
  learner_id UUID NOT NULL REFERENCES learners(id),
  status TEXT NOT NULL CHECK (status IN ('present','absent')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(register_id, learner_id)
);

CREATE INDEX idx_attendance_records_register ON attendance_records(register_id);
CREATE INDEX idx_attendance_records_learner ON attendance_records(learner_id);

-- ============================================================
-- CURRICULUM
-- ============================================================
CREATE TABLE curriculum_sources (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  grade INTEGER NOT NULL,
  subject TEXT NOT NULL,
  pdf_path TEXT NOT NULL,
  uploaded_by UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE curriculum_candidates (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  source_id UUID NOT NULL REFERENCES curriculum_sources(id) ON DELETE CASCADE,
  page_no INTEGER,
  source_text TEXT,
  proposed_type TEXT NOT NULL CHECK (proposed_type IN ('strand','sub_strand','outcome','assessment')),
  proposed_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected')),
  reviewed_by UUID REFERENCES profiles(id),
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_curriculum_candidates_source ON curriculum_candidates(source_id);
CREATE INDEX idx_curriculum_candidates_status ON curriculum_candidates(status);

CREATE TABLE curriculum_items (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  grade INTEGER NOT NULL,
  subject TEXT NOT NULL,
  item_type TEXT NOT NULL CHECK (item_type IN ('strand','sub_strand','outcome','assessment')),
  parent_id UUID REFERENCES curriculum_items(id),
  item_text TEXT NOT NULL,
  source_page INTEGER,
  approved_by UUID REFERENCES profiles(id),
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_curriculum_items_grade ON curriculum_items(grade);
CREATE INDEX idx_curriculum_items_subject ON curriculum_items(subject);
CREATE INDEX idx_curriculum_items_type ON curriculum_items(item_type);
CREATE INDEX idx_curriculum_items_parent ON curriculum_items(parent_id);

-- ============================================================
-- RATINGS (sub-strand performance)
-- ============================================================
CREATE TABLE ratings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  learner_id UUID NOT NULL REFERENCES learners(id),
  sub_strand_id UUID NOT NULL REFERENCES curriculum_items(id),
  class_id UUID NOT NULL REFERENCES classes(id),
  term INTEGER NOT NULL CHECK (term BETWEEN 1 AND 3),
  year INTEGER NOT NULL,
  rating TEXT NOT NULL CHECK (rating IN ('exceeds','meets','approaching','not_yet')),
  rated_by UUID REFERENCES profiles(id),
  rated_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(learner_id, sub_strand_id, term, year)
);

CREATE INDEX idx_ratings_learner ON ratings(learner_id);
CREATE INDEX idx_ratings_sub_strand ON ratings(sub_strand_id);
CREATE INDEX idx_ratings_class ON ratings(class_id);
CREATE INDEX idx_ratings_term ON ratings(term);

-- ============================================================
-- COVERAGE ENTRIES
-- ============================================================
CREATE TABLE coverage_entries (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  class_id UUID NOT NULL REFERENCES classes(id),
  sub_strand_id UUID NOT NULL REFERENCES curriculum_items(id),
  teacher_id UUID NOT NULL REFERENCES profiles(id),
  covered_on DATE NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(class_id, sub_strand_id, teacher_id)
);

CREATE INDEX idx_coverage_class ON coverage_entries(class_id);
CREATE INDEX idx_coverage_teacher ON coverage_entries(teacher_id);
CREATE INDEX idx_coverage_date ON coverage_entries(covered_on);

-- ============================================================
-- SCHEMES OF WORK
-- ============================================================
CREATE TABLE schemes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  teacher_id UUID NOT NULL REFERENCES profiles(id),
  subject_id UUID NOT NULL REFERENCES subjects(id),
  class_id UUID NOT NULL REFERENCES classes(id),
  grade INTEGER NOT NULL,
  term INTEGER NOT NULL CHECK (term BETWEEN 1 AND 3),
  year INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','saved')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_schemes_teacher ON schemes(teacher_id);

CREATE TABLE scheme_weeks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  scheme_id UUID NOT NULL REFERENCES schemes(id) ON DELETE CASCADE,
  week_number INTEGER NOT NULL,
  sub_strand_id UUID REFERENCES curriculum_items(id),
  learning_outcomes TEXT,
  suggested_resources TEXT,
  activities TEXT,
  ai_drafted BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_scheme_weeks_scheme ON scheme_weeks(scheme_id);

-- ============================================================
-- LESSON PLANS
-- ============================================================
CREATE TABLE lesson_plans (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  teacher_id UUID NOT NULL REFERENCES profiles(id),
  class_id UUID NOT NULL REFERENCES classes(id),
  subject_id UUID NOT NULL REFERENCES subjects(id),
  sub_strand_id UUID REFERENCES curriculum_items(id),
  plan_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','saved')),
  version INTEGER DEFAULT 1,
  objectives TEXT,
  activities TEXT,
  resources TEXT,
  assessment TEXT,
  content JSONB, -- full structured content
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_lesson_plans_teacher ON lesson_plans(teacher_id);
CREATE INDEX idx_lesson_plans_class ON lesson_plans(class_id);
CREATE INDEX idx_lesson_plans_date ON lesson_plans(plan_date);

-- ============================================================
-- EXAMS, RUBRICS, MARKS
-- ============================================================
CREATE TABLE exams (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  term INTEGER NOT NULL CHECK (term BETWEEN 1 AND 3),
  year INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed','draft')),
  max_marks INTEGER NOT NULL DEFAULT 100,
  created_by UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE rubrics (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  exam_id UUID NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  criteria JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE marks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  exam_id UUID NOT NULL REFERENCES exams(id),
  learner_id UUID NOT NULL REFERENCES learners(id),
  subject_id UUID NOT NULL REFERENCES subjects(id),
  class_id UUID NOT NULL REFERENCES classes(id),
  score NUMERIC NOT NULL,
  grade TEXT,
  remarks TEXT,
  entered_by UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(exam_id, learner_id, subject_id)
);

CREATE INDEX idx_marks_exam ON marks(exam_id);
CREATE INDEX idx_marks_learner ON marks(learner_id);
CREATE INDEX idx_marks_subject ON marks(subject_id);
CREATE INDEX idx_marks_class ON marks(class_id);

-- ============================================================
-- IMPORT JOBS (Excel import)
-- ============================================================
CREATE TABLE import_jobs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  exam_id UUID NOT NULL REFERENCES exams(id),
  class_id UUID NOT NULL REFERENCES classes(id),
  subject_id UUID NOT NULL REFERENCES subjects(id),
  file_path TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','previewed','confirmed','failed')),
  uploaded_by UUID REFERENCES profiles(id),
  row_count INTEGER DEFAULT 0,
  error_count INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE import_rows (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  job_id UUID NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
  row_number INTEGER NOT NULL,
  admission_no TEXT,
  learner_name TEXT,
  score NUMERIC,
  valid BOOLEAN DEFAULT TRUE,
  errors JSONB,
  learner_id UUID REFERENCES learners(id),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_import_rows_job ON import_rows(job_id);

-- ============================================================
-- FEES & FINANCE
-- ============================================================
CREATE TABLE fee_structures (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  class_id UUID REFERENCES classes(id),
  term INTEGER NOT NULL CHECK (term BETWEEN 1 AND 3),
  year INTEGER NOT NULL,
  amount NUMERIC NOT NULL,
  description TEXT,
  set_by UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(class_id, term, year)
);

CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  learner_id UUID NOT NULL REFERENCES learners(id),
  amount NUMERIC NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('cash','mpesa','bank','cheque','other')),
  reference TEXT,
  payment_date DATE NOT NULL,
  received_by UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_payments_learner ON payments(learner_id);
CREATE INDEX idx_payments_date ON payments(payment_date);

CREATE TABLE receipts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  receipt_no TEXT UNIQUE NOT NULL,
  payment_id UUID NOT NULL REFERENCES payments(id),
  issued_by UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_receipts_number ON receipts(receipt_no);

-- ============================================================
-- STAFF PAYROLL
-- ============================================================
CREATE TABLE staff_payroll (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  staff_id UUID NOT NULL REFERENCES profiles(id) UNIQUE,
  kra_pin TEXT,
  nssf_no TEXT,
  sha_no TEXT,
  bank_name TEXT,
  bank_account TEXT,
  basic_salary NUMERIC,
  allowances JSONB,
  deductions JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- LEAVE
-- ============================================================
CREATE TABLE leave_requests (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  staff_id UUID NOT NULL REFERENCES profiles(id),
  leave_type TEXT NOT NULL CHECK (leave_type IN ('annual','sick','personal','maternity','paternity','compassionate','other')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE leave_decisions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  request_id UUID NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
  decided_by UUID NOT NULL REFERENCES profiles(id),
  decision TEXT NOT NULL CHECK (decision IN ('approved','declined')),
  reason TEXT, -- required for decline
  decided_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_leave_requests_staff ON leave_requests(staff_id);
CREATE INDEX idx_leave_requests_status ON leave_requests(status);

-- ============================================================
-- ANONYMOUS FEEDBACK (no user reference!)
-- ============================================================
CREATE TABLE feedback_submissions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  category TEXT NOT NULL CHECK (category IN ('suggestion','concern','recommendation','other')),
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread','read','actioned')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
  -- NO user_id, NO ip_address, NO device_id
);

CREATE INDEX idx_feedback_category ON feedback_submissions(category);
CREATE INDEX idx_feedback_status ON feedback_submissions(status);

-- ============================================================
-- COMPLAINTS
-- ============================================================
CREATE TABLE complaints (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  from_user_id UUID NOT NULL REFERENCES profiles(id),
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','reviewed','resolved')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_complaints_user ON complaints(from_user_id);
CREATE INDEX idx_complaints_status ON complaints(status);

-- ============================================================
-- PILOT FEEDBACK & REPORTS
-- ============================================================
CREATE TABLE pilot_feedback_items (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  item_number INTEGER,
  verbatim_text TEXT NOT NULL,
  source_document TEXT,
  status TEXT NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started','in_progress','built','tested','open')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE pilot_reports (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  content JSONB NOT NULL, -- structured report with entries
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
  approved_by UUID REFERENCES profiles(id),
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- AUDIT LOG
-- ============================================================
CREATE TABLE audit_log (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  actor_id UUID NOT NULL REFERENCES profiles(id),
  action TEXT NOT NULL,
  table_name TEXT,
  record_id UUID,
  before_data JSONB,
  after_data JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_audit_actor ON audit_log(actor_id);
CREATE INDEX idx_audit_table ON audit_log(table_name);
CREATE INDEX idx_audit_created ON audit_log(created_at);

-- ============================================================
-- SESSIONS (for connect-pg-simple)
-- ============================================================
CREATE TABLE "session" (
  "sid" VARCHAR NOT NULL COLLATE "default",
  "sess" JSON NOT NULL,
  "expire" TIMESTAMP(6) NOT NULL
);
ALTER TABLE "session" ADD CONSTRAINT "session_pkey" PRIMARY KEY ("sid");
CREATE INDEX "IDX_session_expire" ON "session" ("expire");

-- ============================================================
-- Rate limit tracking (for anonymous feedback)
-- ============================================================
CREATE TABLE feedback_rate_limits (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  device_hash TEXT NOT NULL, -- hashed device fingerprint, NOT identifying
  submission_date DATE NOT NULL DEFAULT CURRENT_DATE,
  count INTEGER NOT NULL DEFAULT 1,
  UNIQUE(device_hash, submission_date)
);
