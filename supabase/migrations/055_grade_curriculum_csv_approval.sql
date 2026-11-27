ALTER TABLE curriculum_schemes
  DROP CONSTRAINT IF EXISTS curriculum_schemes_status_check;
ALTER TABLE curriculum_schemes
  ADD CONSTRAINT curriculum_schemes_status_check
  CHECK (status IN ('active', 'pending_approval', 'archived'));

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
        )
    )
  );

CREATE POLICY curriculum_schemes_academic_approval ON curriculum_schemes
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND status = 'pending_approval'
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.id = curriculum_schemes.source_id
        AND source.status = 'approved'
        AND source.verified_by = app_user_id()
        AND source.uploaded_by <> app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND status = 'active'
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.id = curriculum_schemes.source_id
        AND source.status = 'approved'
        AND source.verified_by = app_user_id()
        AND source.uploaded_by <> app_user_id()
    )
  );

CREATE POLICY curriculum_schemes_archive_on_csv_approval ON curriculum_schemes
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND status = 'active'
    AND EXISTS (
      SELECT 1 FROM curriculum_sources replacement
      WHERE replacement.grade = curriculum_schemes.grade
        AND LOWER(replacement.subject) = LOWER(curriculum_schemes.subject)
        AND replacement.year = curriculum_schemes.year
        AND replacement.source_type = 'school_scheme'
        AND replacement.status = 'approved'
        AND replacement.verified_by = app_user_id()
        AND replacement.uploaded_by <> app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND status = 'archived'
    AND EXISTS (
      SELECT 1 FROM curriculum_sources replacement
      WHERE replacement.grade = curriculum_schemes.grade
        AND LOWER(replacement.subject) = LOWER(curriculum_schemes.subject)
        AND replacement.year = curriculum_schemes.year
        AND replacement.source_type = 'school_scheme'
        AND replacement.status = 'approved'
        AND replacement.verified_by = app_user_id()
        AND replacement.uploaded_by <> app_user_id()
    )
  );

DROP POLICY IF EXISTS curriculum_items_read ON curriculum_items;
CREATE POLICY curriculum_items_read ON curriculum_items
  FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'director', 'deputy', 'senior_teacher')
    OR (
      app_user_role() = 'teacher'
      AND approved_at IS NOT NULL
      AND superseded_at IS NULL
      AND app_can_access_curriculum(grade, subject)
      AND (
        source_id IS NULL
        OR EXISTS (
          SELECT 1 FROM curriculum_sources source
          WHERE source.id = curriculum_items.source_id AND source.status = 'approved'
        )
      )
    )
  );

CREATE POLICY curriculum_items_csv_approval ON curriculum_items
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.id = curriculum_items.source_id
        AND source.source_type = 'school_scheme'
        AND source.status = 'approved'
        AND source.verified_by = app_user_id()
        AND source.uploaded_by <> app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND approved_by = app_user_id()
    AND approved_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.id = curriculum_items.source_id
        AND source.source_type = 'school_scheme'
        AND source.status = 'approved'
        AND source.verified_by = app_user_id()
        AND source.uploaded_by <> app_user_id()
    )
  );

CREATE POLICY curriculum_items_archive_on_csv_approval ON curriculum_items
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND superseded_at IS NULL
    AND EXISTS (
      SELECT 1 FROM curriculum_sources old_source
      JOIN curriculum_sources replacement
        ON replacement.grade = old_source.grade
       AND LOWER(replacement.subject) = LOWER(old_source.subject)
       AND replacement.year = old_source.year
      WHERE old_source.id = curriculum_items.source_id
        AND replacement.id <> old_source.id
        AND replacement.source_type = 'school_scheme'
        AND replacement.status = 'approved'
        AND replacement.verified_by = app_user_id()
        AND replacement.uploaded_by <> app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND superseded_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM curriculum_sources old_source
      JOIN curriculum_sources replacement
        ON replacement.grade = old_source.grade
       AND LOWER(replacement.subject) = LOWER(old_source.subject)
       AND replacement.year = old_source.year
      WHERE old_source.id = curriculum_items.source_id
        AND replacement.id <> old_source.id
        AND replacement.source_type = 'school_scheme'
        AND replacement.status = 'approved'
        AND replacement.verified_by = app_user_id()
        AND replacement.uploaded_by <> app_user_id()
    )
  );

CREATE POLICY curriculum_sources_archive_on_csv_approval ON curriculum_sources
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND source_type = 'school_scheme'
    AND archived = FALSE
    AND EXISTS (
      SELECT 1 FROM curriculum_sources replacement
      WHERE replacement.grade = curriculum_sources.grade
        AND LOWER(replacement.subject) = LOWER(curriculum_sources.subject)
        AND replacement.year = curriculum_sources.year
        AND replacement.id <> curriculum_sources.id
        AND replacement.source_type = 'school_scheme'
        AND replacement.status = 'approved'
        AND replacement.verified_by = app_user_id()
        AND replacement.uploaded_by <> app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND source_type = 'school_scheme'
    AND archived = TRUE
    AND EXISTS (
      SELECT 1 FROM curriculum_sources replacement
      WHERE replacement.grade = curriculum_sources.grade
        AND LOWER(replacement.subject) = LOWER(curriculum_sources.subject)
        AND replacement.year = curriculum_sources.year
        AND replacement.id <> curriculum_sources.id
        AND replacement.source_type = 'school_scheme'
        AND replacement.status = 'approved'
        AND replacement.verified_by = app_user_id()
        AND replacement.uploaded_by <> app_user_id()
    )
  );

CREATE POLICY curriculum_sources_academic_review_update ON curriculum_sources
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND status = 'pending'
    AND uploaded_by <> app_user_id()
  )
  WITH CHECK (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND status = 'approved'
    AND uploaded_by <> app_user_id()
    AND approved_by = app_user_id()
    AND verified_by = app_user_id()
  );

CREATE POLICY curriculum_approvals_csv_review ON curriculum_approvals
  FOR ALL TO mrs_app
  USING (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.grade = curriculum_approvals.grade
        AND LOWER(source.subject) = LOWER(curriculum_approvals.subject)
        AND source.source_type = 'school_scheme'
        AND source.status = 'approved'
        AND source.verified_by = app_user_id()
        AND source.uploaded_by <> app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.grade = curriculum_approvals.grade
        AND LOWER(source.subject) = LOWER(curriculum_approvals.subject)
        AND source.source_type = 'school_scheme'
        AND source.status = 'approved'
        AND source.verified_by = app_user_id()
        AND source.uploaded_by <> app_user_id()
    )
  );
