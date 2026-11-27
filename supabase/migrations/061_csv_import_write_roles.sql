-- CSV curriculum import writes chunks and items; allow all DEC-055 upload roles.
DROP POLICY IF EXISTS curriculum_chunks_write ON curriculum_chunks;
CREATE POLICY curriculum_chunks_write ON curriculum_chunks FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher'))
  WITH CHECK (app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher'));

DROP POLICY IF EXISTS curriculum_items_write ON curriculum_items;
CREATE POLICY curriculum_items_write ON curriculum_items FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher'))
  WITH CHECK (app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher'));
