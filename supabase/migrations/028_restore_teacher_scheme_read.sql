-- Restore the teacher's own-scheme read path while keeping Senior Teacher verify access.
DROP POLICY IF EXISTS schemes_access ON schemes;
CREATE POLICY schemes_access ON schemes FOR SELECT TO mrs_app
  USING (
    teacher_id = app_user_id()
    OR (app_user_role() IN ('teacher','senior_teacher')
        AND teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
    OR app_user_role() IN ('developer','director','head_teacher','deputy','senior_teacher')
  );
