ALTER TABLE curriculum_schemes
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_reason TEXT;

DROP POLICY IF EXISTS curriculum_schemes_read ON curriculum_schemes;
CREATE POLICY curriculum_schemes_read ON curriculum_schemes FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director')
    OR (
      status = 'active'
      AND app_user_role() IN ('teacher', 'senior_teacher', 'deputy', 'head_teacher')
    )
  );

DROP POLICY IF EXISTS curriculum_lessons_read ON curriculum_lessons;
CREATE POLICY curriculum_lessons_read ON curriculum_lessons FOR SELECT TO mrs_app
  USING (
    EXISTS (
      SELECT 1 FROM curriculum_schemes cs
      WHERE cs.id = scheme_id
        AND (
          app_user_role() IN ('developer', 'director')
          OR (
            cs.status = 'active'
            AND app_user_role() IN ('teacher', 'senior_teacher', 'deputy', 'head_teacher')
          )
        )
    )
  );
