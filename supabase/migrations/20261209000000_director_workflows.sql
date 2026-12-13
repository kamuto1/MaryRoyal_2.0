-- Director workflows for curriculum approvals, lesson plans, complaints, and library.

DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    EXECUTE $bucket$
      INSERT INTO storage.buckets
        (id, name, public, file_size_limit, allowed_mime_types)
      VALUES
        ('mrs-school-private', 'mrs-school-private', FALSE, 8388608,
         ARRAY[
           'application/pdf',
           'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
           'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
           'image/jpeg',
           'image/png',
           'image/webp',
           'application/json',
           'application/octet-stream'
         ])
      ON CONFLICT (id) DO UPDATE SET
        public = FALSE,
        file_size_limit = GREATEST(COALESCE(storage.buckets.file_size_limit, 8388608), 8388608),
        allowed_mime_types = ARRAY[
          'application/pdf',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'image/jpeg',
          'image/png',
          'image/webp',
          'application/json',
          'application/octet-stream'
        ]
    $bucket$;
  END IF;
END
$$;

CREATE POLICY lesson_plans_director_insert ON lesson_plans
  FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() = 'director');

CREATE POLICY curriculum_schemes_director_academic_approval ON curriculum_schemes
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() = 'director'
    AND status = 'pending_approval'
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.id = curriculum_schemes.source_id
        AND source.source_type = 'school_scheme'
        AND source.status = 'approved'
        AND source.verified_by = app_user_id()
        AND source.uploaded_by <> app_user_id()
    )
  )
  WITH CHECK (
    app_user_role() = 'director'
    AND status = 'active'
    AND EXISTS (
      SELECT 1 FROM curriculum_sources source
      WHERE source.id = curriculum_schemes.source_id
        AND source.source_type = 'school_scheme'
        AND source.status = 'approved'
        AND source.verified_by = app_user_id()
        AND source.uploaded_by <> app_user_id()
    )
  );

CREATE POLICY curriculum_schemes_director_archive_on_csv_approval ON curriculum_schemes
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() = 'director'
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
    app_user_role() = 'director'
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

CREATE POLICY curriculum_items_director_csv_approval ON curriculum_items
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() = 'director'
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
    app_user_role() = 'director'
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

CREATE POLICY curriculum_items_director_archive_on_csv_approval ON curriculum_items
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() = 'director'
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
    app_user_role() = 'director'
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

CREATE POLICY curriculum_sources_director_academic_review_update ON curriculum_sources
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() = 'director'
    AND source_type = 'school_scheme'
    AND status = 'pending'
    AND uploaded_by <> app_user_id()
  )
  WITH CHECK (
    app_user_role() = 'director'
    AND source_type = 'school_scheme'
    AND status = 'approved'
    AND uploaded_by <> app_user_id()
    AND approved_by = app_user_id()
    AND verified_by = app_user_id()
  );

CREATE POLICY curriculum_sources_director_archive_on_csv_approval ON curriculum_sources
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() = 'director'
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
    app_user_role() = 'director'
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

CREATE POLICY curriculum_approvals_director_csv_review ON curriculum_approvals
  FOR ALL TO mrs_app
  USING (
    app_user_role() = 'director'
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
    app_user_role() = 'director'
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

ALTER TABLE complaints
  ADD COLUMN IF NOT EXISTS to_user_id UUID REFERENCES profiles(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_complaints_recipient_created
  ON complaints (to_user_id, created_at DESC)
  WHERE to_user_id IS NOT NULL;

DROP POLICY IF EXISTS complaints_read ON complaints;
CREATE POLICY complaints_read ON complaints
  FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('director', 'head_teacher')
    OR from_user_id = app_user_id()
    OR to_user_id = app_user_id()
  );

DROP POLICY IF EXISTS complaints_submit ON complaints;
CREATE POLICY complaints_submit ON complaints
  FOR INSERT TO mrs_app
  WITH CHECK (
    from_user_id = app_user_id()
    AND app_user_role() IN (
      'developer', 'director', 'head_teacher', 'deputy', 'senior_teacher',
      'teacher', 'secretary', 'accountant', 'non_teaching_staff', 'learner', 'parent'
    )
    AND (
      to_user_id IS NULL
      OR (
        app_user_role() = 'director'
        AND EXISTS (
          SELECT 1 FROM profiles recipient
          WHERE recipient.id = to_user_id AND recipient.status = 'active'
        )
      )
    )
  );

ALTER TABLE library_book_loans
  ADD COLUMN IF NOT EXISTS lost_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lost_by UUID REFERENCES profiles(id);
ALTER TABLE library_book_loans
  DROP CONSTRAINT IF EXISTS library_book_loans_status_check;
ALTER TABLE library_book_loans
  ADD CONSTRAINT library_book_loans_status_check
  CHECK (status IN ('awaiting_receipt', 'issued', 'return_requested', 'returned', 'lost'));
ALTER TABLE library_book_loans
  DROP CONSTRAINT IF EXISTS library_book_loans_loss_details_check;
ALTER TABLE library_book_loans
  ADD CONSTRAINT library_book_loans_loss_details_check
  CHECK (status <> 'lost' OR (lost_at IS NOT NULL AND lost_by IS NOT NULL));

GRANT UPDATE (lost_at, lost_by) ON library_book_loans TO mrs_app;
CREATE INDEX IF NOT EXISTS idx_learning_course_enrollments_course_status
  ON learning_course_enrollments (course_id, status);

CREATE POLICY library_books_director_read ON library_books
  FOR SELECT TO mrs_app
  USING (app_user_role() = 'director');
CREATE POLICY library_books_director_insert ON library_books
  FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() = 'director' AND created_by = app_user_id());
CREATE POLICY library_books_director_update ON library_books
  FOR UPDATE TO mrs_app
  USING (app_user_role() = 'director')
  WITH CHECK (app_user_role() = 'director');

CREATE POLICY library_book_loans_director_read ON library_book_loans
  FOR SELECT TO mrs_app
  USING (app_user_role() = 'director');
CREATE POLICY library_book_loans_director_insert ON library_book_loans
  FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() = 'director'
    AND issued_by = app_user_id()
    AND EXISTS (
      SELECT 1 FROM profiles borrower
      WHERE borrower.id = teacher_id
        AND borrower.role IN ('teacher', 'senior_teacher')
        AND borrower.status = 'active'
    )
  );
CREATE POLICY library_book_loans_director_return_update ON library_book_loans
  FOR UPDATE TO mrs_app
  USING (app_user_role() = 'director' AND status = 'return_requested')
  WITH CHECK (
    app_user_role() = 'director'
    AND status = 'returned'
    AND return_confirmed_by = app_user_id()
  );
CREATE POLICY library_book_loans_manager_mark_lost ON library_book_loans
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('deputy', 'director')
    AND status IN ('awaiting_receipt', 'issued', 'return_requested')
  )
  WITH CHECK (
    app_user_role() IN ('deputy', 'director')
    AND status = 'lost'
    AND lost_at IS NOT NULL
    AND lost_by = app_user_id()
  );

ALTER TABLE learning_courses ALTER COLUMN certificate_enabled SET DEFAULT TRUE;
UPDATE learning_courses SET certificate_enabled = TRUE WHERE certificate_enabled = FALSE;
