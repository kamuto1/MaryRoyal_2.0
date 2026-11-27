-- Stage E Hardening: Align RLS policies for fee structures, complaints, and access rules

-- 1. Fee structures: readable by all roles needing it; writable ONLY by director and head_teacher
DROP POLICY IF EXISTS fee_structures_write ON fee_structures;
CREATE POLICY fee_structures_write ON fee_structures FOR ALL TO mrs_app
  USING (app_user_role() IN ('director', 'head_teacher'))
  WITH CHECK (app_user_role() IN ('director', 'head_teacher'));

-- 2. Complaints: visible to director, head_teacher, and the complainant themselves (from_user_id = app_user_id())
DROP POLICY IF EXISTS complaints_read ON complaints;
CREATE POLICY complaints_read ON complaints FOR SELECT TO mrs_app
  USING (app_user_role() IN ('director', 'head_teacher') OR from_user_id = app_user_id());

DROP POLICY IF EXISTS complaints_resolve ON complaints;
CREATE POLICY complaints_resolve ON complaints FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('director', 'head_teacher'))
  WITH CHECK (app_user_role() IN ('director', 'head_teacher'));
