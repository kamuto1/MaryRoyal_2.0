-- Senior Teacher is an allowed curriculum upload role (DEC-055); CSV and
-- design imports may need to add a missing learning area to the catalogue.
DROP POLICY IF EXISTS subjects_write ON subjects;
CREATE POLICY subjects_write ON subjects FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'))
  WITH CHECK (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'));
