-- Curriculum source upload controls remain broader for school design PDFs,
-- while CSV curriculum imports are restricted to Developer and Deputy.
DROP POLICY IF EXISTS curriculum_schemes_director_csv_insert ON curriculum_schemes;
DROP POLICY IF EXISTS curriculum_lessons_director_csv_insert ON curriculum_lessons;
DROP POLICY IF EXISTS curriculum_chunks_director_csv_insert ON curriculum_chunks;
DROP POLICY IF EXISTS curriculum_items_director_csv_insert ON curriculum_items;

DROP POLICY IF EXISTS curriculum_schemes_write ON curriculum_schemes;
CREATE POLICY curriculum_schemes_write ON curriculum_schemes FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer', 'deputy'))
  WITH CHECK (app_user_role() IN ('developer', 'deputy'));

DROP POLICY IF EXISTS curriculum_lessons_write ON curriculum_lessons;
CREATE POLICY curriculum_lessons_write ON curriculum_lessons FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('developer', 'deputy'));
DROP POLICY IF EXISTS curriculum_lessons_editor_update ON curriculum_lessons;
CREATE POLICY curriculum_lessons_editor_update ON curriculum_lessons FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer', 'teacher', 'head_teacher', 'deputy', 'senior_teacher'))
  WITH CHECK (app_user_role() IN ('developer', 'teacher', 'head_teacher', 'deputy', 'senior_teacher'));

DROP POLICY IF EXISTS curriculum_chunks_write ON curriculum_chunks;
CREATE POLICY curriculum_chunks_write ON curriculum_chunks FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer', 'deputy'))
  WITH CHECK (app_user_role() IN ('developer', 'deputy'));

DROP POLICY IF EXISTS curriculum_items_write ON curriculum_items;
CREATE POLICY curriculum_items_write ON curriculum_items FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('developer', 'deputy'));

-- Enforce the reviewer hierarchy at the database boundary as well as in the
-- application routes. A headteacher may self-approve their own design PDF only.
DROP POLICY IF EXISTS curriculum_sources_academic_review_update ON curriculum_sources;
CREATE POLICY curriculum_sources_academic_review_update ON curriculum_sources
  FOR UPDATE TO mrs_app
  USING (
    status = 'pending'
    AND (
      (app_user_role() = 'deputy' AND uploaded_by_role IN ('senior_teacher', 'developer', 'head_teacher'))
      OR (app_user_role() = 'head_teacher' AND uploaded_by_role IN ('deputy', 'developer'))
      OR (app_user_role() = 'head_teacher' AND uploaded_by = app_user_id()
          AND source_type = 'school_design' AND uploaded_by_role = 'head_teacher')
      OR (app_user_role() = 'developer' AND uploaded_by <> app_user_id())
    )
  )
  WITH CHECK (
    status IN ('approved', 'rejected')
    AND verified_by = app_user_id()
    AND (
      (app_user_role() = 'deputy' AND uploaded_by_role IN ('senior_teacher', 'developer', 'head_teacher'))
      OR (app_user_role() = 'head_teacher' AND uploaded_by_role IN ('deputy', 'developer'))
      OR (app_user_role() = 'head_teacher' AND uploaded_by = app_user_id()
          AND source_type = 'school_design' AND uploaded_by_role = 'head_teacher')
      OR (app_user_role() = 'developer' AND uploaded_by <> app_user_id())
    )
  );

DROP POLICY IF EXISTS curriculum_schemes_academic_approval ON curriculum_schemes;
CREATE POLICY curriculum_schemes_academic_approval ON curriculum_schemes
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'deputy')
    AND status = 'pending_approval'
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.id = curriculum_schemes.source_id
        AND source.status = 'approved' AND source.verified_by = app_user_id()
        AND source.uploaded_by <> app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher', 'deputy')
    AND status = 'active'
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.id = curriculum_schemes.source_id
        AND source.status = 'approved' AND source.verified_by = app_user_id()
        AND source.uploaded_by <> app_user_id()
    )
  );

DROP POLICY IF EXISTS curriculum_schemes_archive_on_csv_approval ON curriculum_schemes;
CREATE POLICY curriculum_schemes_archive_on_csv_approval ON curriculum_schemes
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'deputy') AND status = 'active'
    AND EXISTS (
      SELECT 1 FROM curriculum_sources replacement
      WHERE replacement.grade = curriculum_schemes.grade
        AND LOWER(replacement.subject) = LOWER(curriculum_schemes.subject)
        AND replacement.year = curriculum_schemes.year AND replacement.source_type = 'school_scheme'
        AND replacement.status = 'approved' AND replacement.verified_by = app_user_id()
        AND replacement.uploaded_by <> app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher', 'deputy') AND status = 'archived'
    AND EXISTS (
      SELECT 1 FROM curriculum_sources replacement
      WHERE replacement.grade = curriculum_schemes.grade
        AND LOWER(replacement.subject) = LOWER(curriculum_schemes.subject)
        AND replacement.year = curriculum_schemes.year AND replacement.source_type = 'school_scheme'
        AND replacement.status = 'approved' AND replacement.verified_by = app_user_id()
        AND replacement.uploaded_by <> app_user_id()
    )
  );

DROP POLICY IF EXISTS curriculum_items_csv_approval ON curriculum_items;
CREATE POLICY curriculum_items_csv_approval ON curriculum_items
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'deputy')
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.id = curriculum_items.source_id AND source.source_type = 'school_scheme'
        AND source.status = 'approved' AND source.verified_by = app_user_id()
        AND source.uploaded_by <> app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher', 'deputy')
    AND approved_by = app_user_id() AND approved_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.id = curriculum_items.source_id AND source.source_type = 'school_scheme'
        AND source.status = 'approved' AND source.verified_by = app_user_id()
        AND source.uploaded_by <> app_user_id()
    )
  );

DROP POLICY IF EXISTS curriculum_items_archive_on_csv_approval ON curriculum_items;
CREATE POLICY curriculum_items_archive_on_csv_approval ON curriculum_items
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'deputy') AND superseded_at IS NULL
    AND EXISTS (
      SELECT 1 FROM curriculum_sources old_source
      JOIN curriculum_sources replacement
        ON replacement.grade = old_source.grade
       AND LOWER(replacement.subject) = LOWER(old_source.subject)
       AND replacement.year = old_source.year
      WHERE old_source.id = curriculum_items.source_id AND replacement.id <> old_source.id
        AND replacement.source_type = 'school_scheme' AND replacement.status = 'approved'
        AND replacement.verified_by = app_user_id() AND replacement.uploaded_by <> app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher', 'deputy') AND superseded_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM curriculum_sources old_source
      JOIN curriculum_sources replacement
        ON replacement.grade = old_source.grade
       AND LOWER(replacement.subject) = LOWER(old_source.subject)
       AND replacement.year = old_source.year
      WHERE old_source.id = curriculum_items.source_id AND replacement.id <> old_source.id
        AND replacement.source_type = 'school_scheme' AND replacement.status = 'approved'
        AND replacement.verified_by = app_user_id() AND replacement.uploaded_by <> app_user_id()
    )
  );

DROP POLICY IF EXISTS curriculum_approvals_csv_review ON curriculum_approvals;
CREATE POLICY curriculum_approvals_csv_review ON curriculum_approvals
  FOR ALL TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'deputy')
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.grade = curriculum_approvals.grade
        AND LOWER(source.subject) = LOWER(curriculum_approvals.subject)
        AND source.source_type = 'school_scheme' AND source.status = 'approved'
        AND source.verified_by = app_user_id() AND source.uploaded_by <> app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher', 'deputy')
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.grade = curriculum_approvals.grade
        AND LOWER(source.subject) = LOWER(curriculum_approvals.subject)
        AND source.source_type = 'school_scheme' AND source.status = 'approved'
        AND source.verified_by = app_user_id() AND source.uploaded_by <> app_user_id()
    )
  );

DROP POLICY IF EXISTS curriculum_sources_archive_on_csv_approval ON curriculum_sources;
CREATE POLICY curriculum_sources_archive_on_csv_approval ON curriculum_sources
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'deputy')
    AND source_type = 'school_scheme' AND archived = FALSE
    AND EXISTS (
      SELECT 1 FROM curriculum_sources replacement
      WHERE replacement.grade = curriculum_sources.grade
        AND LOWER(replacement.subject) = LOWER(curriculum_sources.subject)
        AND replacement.year = curriculum_sources.year
        AND replacement.id <> curriculum_sources.id AND replacement.source_type = 'school_scheme'
        AND replacement.status = 'approved' AND replacement.verified_by = app_user_id()
        AND replacement.uploaded_by <> app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher', 'deputy')
    AND source_type = 'school_scheme' AND archived = TRUE
    AND EXISTS (
      SELECT 1 FROM curriculum_sources replacement
      WHERE replacement.grade = curriculum_sources.grade
        AND LOWER(replacement.subject) = LOWER(curriculum_sources.subject)
        AND replacement.year = curriculum_sources.year
        AND replacement.id <> curriculum_sources.id AND replacement.source_type = 'school_scheme'
        AND replacement.status = 'approved' AND replacement.verified_by = app_user_id()
        AND replacement.uploaded_by <> app_user_id()
    )
  );

DROP POLICY IF EXISTS curriculum_sources_design_replacement_archive ON curriculum_sources;
CREATE POLICY curriculum_sources_design_replacement_archive ON curriculum_sources
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'deputy')
    AND source_type = 'school_design' AND status = 'approved' AND archived = FALSE
    AND EXISTS (
      SELECT 1 FROM curriculum_sources replacement
      WHERE replacement.grade = curriculum_sources.grade
        AND LOWER(replacement.subject) = LOWER(curriculum_sources.subject)
        AND replacement.year = curriculum_sources.year AND replacement.id <> curriculum_sources.id
        AND replacement.source_type = 'school_design' AND replacement.status = 'approved'
        AND replacement.verified_by = app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher', 'deputy')
    AND source_type = 'school_design' AND status = 'approved' AND archived = TRUE
    AND file_purge_after IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM curriculum_sources replacement
      WHERE replacement.grade = curriculum_sources.grade
        AND LOWER(replacement.subject) = LOWER(curriculum_sources.subject)
        AND replacement.year = curriculum_sources.year AND replacement.id <> curriculum_sources.id
        AND replacement.source_type = 'school_design' AND replacement.status = 'approved'
        AND replacement.verified_by = app_user_id()
    )
  );

-- Headteachers and deputies can correct delivery records while preserving the
-- original teacher as the record owner. Routes validate the class assignment
-- and audit the acting manager.
ALTER TABLE curriculum_lesson_completions
  ADD COLUMN IF NOT EXISTS recorded_by UUID REFERENCES profiles(id) ON DELETE SET NULL;

DROP POLICY IF EXISTS curriculum_lesson_completions_update ON curriculum_lesson_completions;
CREATE POLICY curriculum_lesson_completions_update ON curriculum_lesson_completions
  FOR UPDATE TO mrs_app
  USING (
    (user_id = app_user_id() AND app_user_role() IN ('teacher', 'senior_teacher'))
    OR app_user_role() IN ('head_teacher', 'deputy', 'director', 'developer')
  )
  WITH CHECK (
    (user_id = app_user_id() AND app_user_role() IN ('teacher', 'senior_teacher'))
    OR app_user_role() IN ('head_teacher', 'deputy', 'director', 'developer')
  );
DROP POLICY IF EXISTS curriculum_lesson_completions_insert ON curriculum_lesson_completions;
CREATE POLICY curriculum_lesson_completions_insert ON curriculum_lesson_completions
  FOR INSERT TO mrs_app
  WITH CHECK (
    user_id = app_user_id()
    AND app_user_role() IN ('teacher', 'senior_teacher', 'head_teacher', 'deputy', 'director', 'developer')
  );

ALTER TABLE curriculum_sources
  ADD COLUMN IF NOT EXISTS file_purge_after TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS file_purged_at TIMESTAMPTZ;

ALTER TABLE record_of_work_submissions
  ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reviewer_comment TEXT NOT NULL DEFAULT '';

ALTER TABLE record_of_work_submissions
  DROP CONSTRAINT IF EXISTS record_of_work_submissions_approval_status_check;
ALTER TABLE record_of_work_submissions
  ADD CONSTRAINT record_of_work_submissions_approval_status_check
  CHECK (approval_status IN ('pending', 'approved', 'changes_requested'));

GRANT UPDATE ON record_of_work_submissions TO mrs_app;
DROP POLICY IF EXISTS record_of_work_submissions_review_update ON record_of_work_submissions;
CREATE POLICY record_of_work_submissions_review_update ON record_of_work_submissions
  FOR UPDATE TO mrs_app
  USING (
    approval_status = 'pending'
    AND EXISTS (
      SELECT 1 FROM profiles owner
      WHERE owner.id = record_of_work_submissions.teacher_id
        AND (
          (owner.role = 'teacher' AND app_user_role() IN ('deputy', 'senior_teacher'))
          OR (owner.role = 'senior_teacher' AND app_user_role() = 'deputy')
          OR (owner.role = 'deputy' AND app_user_role() = 'head_teacher')
          OR (owner.role = 'head_teacher' AND app_user_role() = 'director')
          OR (owner.role = 'director' AND app_user_role() = 'developer')
        )
    )
  )
  WITH CHECK (
    approval_status IN ('approved', 'changes_requested')
    AND reviewed_by = app_user_id()
    AND reviewed_at IS NOT NULL
  );

CREATE INDEX IF NOT EXISTS idx_curriculum_sources_design_retention
  ON curriculum_sources (file_purge_after, pdf_path)
  WHERE source_type = 'school_design'
    AND archived IS TRUE
    AND file_purged_at IS NULL;
