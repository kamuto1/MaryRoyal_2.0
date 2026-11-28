ALTER TABLE curriculum_sources
  ADD COLUMN IF NOT EXISTS file_purge_after TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS file_purged_at TIMESTAMPTZ;

-- Existing replaced imports get the same 30-day recovery window measured from
-- the date they were archived. Only original grade CSVs are eligible.
UPDATE curriculum_sources
SET file_purge_after = NOW() + INTERVAL '30 days'
WHERE source_type = 'school_scheme'
  AND archived IS TRUE
  AND file_purge_after IS NULL
  AND file_purged_at IS NULL
  AND pdf_path LIKE '/uploads/curriculum/%';

CREATE INDEX IF NOT EXISTS idx_curriculum_sources_csv_retention
  ON curriculum_sources (file_purge_after, pdf_path)
  WHERE source_type = 'school_scheme'
    AND archived IS TRUE
    AND file_purged_at IS NULL;

DROP POLICY IF EXISTS curriculum_schemes_read ON curriculum_schemes;
CREATE POLICY curriculum_schemes_read ON curriculum_schemes
  FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director')
    OR (
      status = 'active'
      AND app_user_role() IN ('teacher', 'senior_teacher', 'deputy', 'head_teacher')
      AND EXISTS (
        SELECT 1 FROM curriculum_sources source
        WHERE source.id = curriculum_schemes.source_id AND source.status = 'approved'
      )
    )
    OR (
      status = 'pending_approval'
      AND app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    )
    OR (
      status = 'archived'
      AND app_user_role() IN ('teacher', 'senior_teacher')
      AND EXISTS (
        SELECT 1 FROM curriculum_lesson_completions completion
        WHERE completion.scheme_id = curriculum_schemes.id
          AND completion.user_id = app_user_id()
      )
    )
  );

DROP POLICY IF EXISTS curriculum_lessons_read ON curriculum_lessons;
CREATE POLICY curriculum_lessons_read ON curriculum_lessons
  FOR SELECT TO mrs_app
  USING (
    EXISTS (
      SELECT 1 FROM curriculum_schemes scheme
      JOIN curriculum_sources source ON source.id = scheme.source_id
      WHERE scheme.id = curriculum_lessons.scheme_id
        AND (
          app_user_role() IN ('developer', 'director')
          OR (
            scheme.status = 'active'
            AND source.status = 'approved'
            AND app_user_role() IN ('teacher', 'senior_teacher', 'deputy', 'head_teacher')
          )
          OR (
            scheme.status = 'pending_approval'
            AND source.status = 'pending'
            AND app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
          )
          OR (
            scheme.status = 'archived'
            AND source.status = 'approved'
            AND app_user_role() IN ('teacher', 'senior_teacher')
            AND EXISTS (
              SELECT 1 FROM curriculum_lesson_completions completion
              WHERE completion.scheme_id = curriculum_lessons.scheme_id
                AND completion.lesson_id = curriculum_lessons.lesson_id
                AND completion.user_id = app_user_id()
            )
          )
        )
    )
  );
