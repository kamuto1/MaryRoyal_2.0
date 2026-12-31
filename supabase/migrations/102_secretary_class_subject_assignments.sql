-- The class workspace exposes subject-teacher assignment to Secretaries.
-- Align the database write policy with that existing route-level permission.
DROP POLICY IF EXISTS class_subjects_write ON class_subjects;
CREATE POLICY class_subjects_write ON class_subjects FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','secretary'))
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher','secretary'));
