-- DEC-049: Senior Teacher must be able to read schemes in order to verify them.
DROP POLICY IF EXISTS schemes_access ON schemes;
CREATE POLICY schemes_access ON schemes FOR SELECT TO mrs_app
  USING (
    teacher_id = app_user_id()
    OR (app_user_role() IN ('teacher','senior_teacher')
        AND teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
    OR app_user_role() IN ('developer','director','head_teacher','deputy','senior_teacher')
  );

DROP POLICY IF EXISTS scheme_weeks_access ON scheme_weeks;
CREATE POLICY scheme_weeks_access ON scheme_weeks FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer','director','head_teacher','deputy','senior_teacher')
    OR EXISTS (SELECT 1 FROM schemes s WHERE s.id = scheme_id AND s.teacher_id = app_user_id())
  );
