-- Migration 011: Defect Fixes & Enhanced Capabilities
-- Mary Royal School System

-- 1. Profiles RLS: Allow Secretary, Head Teacher, and Director to insert 'learner' profiles
DROP POLICY IF EXISTS profiles_write ON profiles;

CREATE POLICY profiles_write ON profiles
  FOR ALL
  TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director')
    OR (app_user_role() IN ('head_teacher', 'secretary') AND role = 'learner')
    OR id = app_user_id()
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'director')
    OR (app_user_role() IN ('head_teacher', 'secretary') AND role = 'learner')
    OR id = app_user_id()
  );

-- 2. Classes RLS: Allow Secretary, Head Teacher, Director, and Developer to insert and update classes
DROP POLICY IF EXISTS classes_write ON classes;

CREATE POLICY classes_write ON classes
  FOR ALL
  TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'secretary')
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'secretary')
  );

-- 3. User Notifications Table for unified notification and unread badge system
CREATE TABLE IF NOT EXISTS user_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  section VARCHAR(50) NOT NULL, -- 'leave', 'welfare', 'schemes', 'lesson_plans', 'curriculum', 'diary', 'exams'
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_notifications_user_section ON user_notifications(user_id, section, is_read);

ALTER TABLE user_notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_notifications_all ON user_notifications;
CREATE POLICY user_notifications_all ON user_notifications
  FOR ALL
  TO mrs_app
  USING (
    user_id = app_user_id()
    OR app_user_role() IN ('developer', 'director', 'head_teacher')
  )
  WITH CHECK (
    TRUE
  );

-- 4. Enhance Learners Table with Full Admission Fields
ALTER TABLE learners
  ADD COLUMN IF NOT EXISTS nationality TEXT DEFAULT 'Kenyan',
  ADD COLUMN IF NOT EXISTS county TEXT,
  ADD COLUMN IF NOT EXISTS sub_county TEXT,
  ADD COLUMN IF NOT EXISTS birth_cert_no TEXT,
  ADD COLUMN IF NOT EXISTS nemis_upi TEXT,
  ADD COLUMN IF NOT EXISTS previous_school TEXT,
  ADD COLUMN IF NOT EXISTS class_applied_for UUID REFERENCES classes(id),
  ADD COLUMN IF NOT EXISTS nearest_landmark TEXT,
  ADD COLUMN IF NOT EXISTS transport_mode TEXT,
  ADD COLUMN IF NOT EXISTS parent1_name TEXT,
  ADD COLUMN IF NOT EXISTS parent1_relationship TEXT,
  ADD COLUMN IF NOT EXISTS parent1_phone TEXT,
  ADD COLUMN IF NOT EXISTS parent1_email TEXT,
  ADD COLUMN IF NOT EXISTS parent1_occupation TEXT,
  ADD COLUMN IF NOT EXISTS parent1_residence TEXT,
  ADD COLUMN IF NOT EXISTS parent1_id_no TEXT,
  ADD COLUMN IF NOT EXISTS parent2_name TEXT,
  ADD COLUMN IF NOT EXISTS parent2_relationship TEXT,
  ADD COLUMN IF NOT EXISTS parent2_phone TEXT,
  ADD COLUMN IF NOT EXISTS parent2_email TEXT,
  ADD COLUMN IF NOT EXISTS parent2_occupation TEXT,
  ADD COLUMN IF NOT EXISTS parent2_residence TEXT,
  ADD COLUMN IF NOT EXISTS parent2_id_no TEXT,
  ADD COLUMN IF NOT EXISTS emergency_name TEXT,
  ADD COLUMN IF NOT EXISTS emergency_relationship TEXT,
  ADD COLUMN IF NOT EXISTS emergency_phone TEXT,
  ADD COLUMN IF NOT EXISTS blood_group TEXT,
  ADD COLUMN IF NOT EXISTS allergies TEXT,
  ADD COLUMN IF NOT EXISTS chronic_conditions TEXT,
  ADD COLUMN IF NOT EXISTS immunisation_status TEXT,
  ADD COLUMN IF NOT EXISTS special_needs TEXT,
  ADD COLUMN IF NOT EXISTS dietary_needs TEXT,
  ADD COLUMN IF NOT EXISTS doc_photo_submitted BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS doc_birth_cert_submitted BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS doc_parent_id_submitted BOOLEAN DEFAULT FALSE;

-- 5. Schemes and Lesson Plans Workflow Enhancements
ALTER TABLE schemes
  ADD COLUMN IF NOT EXISTS approval_comment TEXT,
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES profiles(id),
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

ALTER TABLE lesson_plans
  ADD COLUMN IF NOT EXISTS approval_comment TEXT,
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES profiles(id),
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

ALTER TABLE scheme_weeks
  ADD COLUMN IF NOT EXISTS assessment TEXT,
  ADD COLUMN IF NOT EXISTS key_inquiry_questions TEXT;

-- Update schemes RLS update policy for Deputy, HT, and Director approvals
DROP POLICY IF EXISTS schemes_update ON schemes;
CREATE POLICY schemes_update ON schemes
  FOR UPDATE
  TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR (teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR (teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
  );

DROP POLICY IF EXISTS lesson_plans_update ON lesson_plans;
CREATE POLICY lesson_plans_update ON lesson_plans
  FOR UPDATE
  TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR (teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR (teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
  );

-- 6. Daily Register Downloads Table
CREATE TABLE IF NOT EXISTS daily_register_downloads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  register_date DATE NOT NULL,
  downloaded_by UUID NOT NULL REFERENCES profiles(id),
  file_type VARCHAR(20) NOT NULL, -- 'excel', 'print'
  downloaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_daily_reg_date ON daily_register_downloads(register_date);

ALTER TABLE daily_register_downloads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS daily_register_downloads_access ON daily_register_downloads;
CREATE POLICY daily_register_downloads_access ON daily_register_downloads
  FOR ALL
  TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'secretary')
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'secretary')
  );
