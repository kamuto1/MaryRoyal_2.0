-- Curriculum Assistant allows teachers to edit lesson content. Keep the
-- database update policy aligned with the route's lesson editor roles.
DROP POLICY IF EXISTS curriculum_lessons_editor_update ON curriculum_lessons;
CREATE POLICY curriculum_lessons_editor_update ON curriculum_lessons
  FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer', 'teacher', 'deputy', 'senior_teacher'))
  WITH CHECK (app_user_role() IN ('developer', 'teacher', 'deputy', 'senior_teacher'));
