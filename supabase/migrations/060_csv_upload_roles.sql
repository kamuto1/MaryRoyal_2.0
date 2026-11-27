-- CSV curriculum/scheme imports are available to all DEC-055 upload roles.
DROP POLICY IF EXISTS curriculum_schemes_write ON curriculum_schemes;
CREATE POLICY curriculum_schemes_write ON curriculum_schemes FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher'))
  WITH CHECK (app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher'));

DROP POLICY IF EXISTS curriculum_lessons_write ON curriculum_lessons;
CREATE POLICY curriculum_lessons_write ON curriculum_lessons FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher'))
  WITH CHECK (app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher'));
