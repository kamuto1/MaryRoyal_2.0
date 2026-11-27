DROP POLICY IF EXISTS lesson_plans_access ON lesson_plans;
CREATE POLICY lesson_plans_access ON lesson_plans
  FOR SELECT TO mrs_app
  USING (
    (teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
    OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR (app_user_role() = 'senior_teacher' AND status IN ('submitted', 'approved', 'returned'))
  );

DROP POLICY IF EXISTS lesson_plans_update ON lesson_plans;
CREATE POLICY lesson_plans_update ON lesson_plans
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR (app_user_role() = 'senior_teacher' AND status = 'submitted')
    OR (teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher')
    OR (teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
  );
