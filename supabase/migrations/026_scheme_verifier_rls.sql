-- DEC-049: Senior Teacher may verify schemes; HT/ST/Deputy create and submit.
DROP POLICY IF EXISTS schemes_update ON schemes;
CREATE POLICY schemes_update ON schemes
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher')
    OR (teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher')
    OR (teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
  );

DROP POLICY IF EXISTS schemes_write ON schemes;
CREATE POLICY schemes_write ON schemes
  FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher', 'deputy', 'director')
    OR (app_user_role() IN ('teacher', 'senior_teacher')
        AND teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
  );
