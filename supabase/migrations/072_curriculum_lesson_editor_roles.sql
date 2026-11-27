-- Lesson content can be edited in the Curriculum Assistant by the curator
-- roles only. Keep the existing CSV import roles on INSERT.
DROP POLICY IF EXISTS curriculum_lessons_write ON curriculum_lessons;
CREATE POLICY curriculum_lessons_write ON curriculum_lessons
  FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher'));

DROP POLICY IF EXISTS curriculum_lessons_editor_update ON curriculum_lessons;
CREATE POLICY curriculum_lessons_editor_update ON curriculum_lessons
  FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer', 'deputy', 'senior_teacher'))
  WITH CHECK (app_user_role() IN ('developer', 'deputy', 'senior_teacher'));
