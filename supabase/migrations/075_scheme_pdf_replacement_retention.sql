ALTER TABLE curriculum_scheme_documents
  ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS purged_at TIMESTAMPTZ;

-- If older deployments accumulated multiple active files for the same scheme,
-- retain the newest one and give older objects a full 30-day cleanup window.
WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (
    PARTITION BY grade, LOWER(subject), term, year
    ORDER BY created_at DESC, id DESC
  ) AS position
  FROM curriculum_scheme_documents
  WHERE superseded_at IS NULL
)
UPDATE curriculum_scheme_documents document
SET superseded_at = NOW(), purge_after = NOW() + INTERVAL '30 days', updated_at = NOW()
FROM ranked
WHERE document.id = ranked.id AND ranked.position > 1;

DROP INDEX IF EXISTS idx_curriculum_scheme_documents_hash;
CREATE UNIQUE INDEX IF NOT EXISTS idx_curriculum_scheme_documents_hash_current
  ON curriculum_scheme_documents (grade, LOWER(subject), term, year, file_hash)
  WHERE superseded_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_curriculum_scheme_documents_one_current
  ON curriculum_scheme_documents (grade, LOWER(subject), term, year)
  WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_curriculum_scheme_documents_retention
  ON curriculum_scheme_documents (purge_after, id)
  WHERE superseded_at IS NOT NULL AND purged_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_user_notifications_unread_section
  ON user_notifications (user_id, section)
  WHERE is_read = FALSE;

DROP POLICY IF EXISTS curriculum_scheme_documents_read ON curriculum_scheme_documents;
CREATE POLICY curriculum_scheme_documents_read ON curriculum_scheme_documents
  FOR SELECT TO mrs_app
  USING (
    superseded_at IS NULL
    AND (
      app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher', 'director')
      OR (app_user_role() = 'teacher' AND (status = 'approved' OR uploaded_by = app_user_id()))
    )
  );

DROP POLICY IF EXISTS curriculum_scheme_documents_update ON curriculum_scheme_documents;
CREATE POLICY curriculum_scheme_documents_update ON curriculum_scheme_documents
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND uploaded_by <> app_user_id()
    AND status = 'pending'
    AND superseded_at IS NULL
  )
  WITH CHECK (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND uploaded_by <> app_user_id()
    AND status IN ('approved', 'returned')
    AND approved_by = app_user_id()
    AND superseded_at IS NULL
  );

DROP POLICY IF EXISTS curriculum_scheme_documents_supersede ON curriculum_scheme_documents;
CREATE POLICY curriculum_scheme_documents_supersede ON curriculum_scheme_documents
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher')
    AND superseded_at IS NULL
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher')
    AND superseded_at IS NOT NULL
    AND purge_after IS NOT NULL
  );
