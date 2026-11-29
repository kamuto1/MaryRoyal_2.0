-- Keep admission authorization consistent between application routes and RLS.
DROP POLICY IF EXISTS profiles_write ON profiles;
CREATE POLICY profiles_write ON profiles
  FOR ALL TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director')
    OR (app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher', 'secretary') AND role = 'learner')
    OR id = app_user_id()
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'director')
    OR (app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher', 'secretary') AND role = 'learner')
    OR id = app_user_id()
  );

DROP POLICY IF EXISTS learners_write ON learners;
CREATE POLICY learners_write ON learners FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary'));
DROP POLICY IF EXISTS learners_update ON learners;
CREATE POLICY learners_update ON learners FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary'))
  WITH CHECK (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary'));

DROP POLICY IF EXISTS guardians_write ON guardians;
CREATE POLICY guardians_write ON guardians FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary'))
  WITH CHECK (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary'));

DROP POLICY IF EXISTS learner_guardians_write ON learner_guardians;
CREATE POLICY learner_guardians_write ON learner_guardians FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary'))
  WITH CHECK (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary'));

DROP POLICY IF EXISTS admissions_access ON admissions;
CREATE POLICY admissions_access ON admissions FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary')
    OR submitted_by = app_user_id())
  WITH CHECK (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary')
    OR submitted_by = app_user_id());
