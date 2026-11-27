ALTER TABLE curriculum_scheme_documents
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'returned')),
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES profiles(id),
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approval_comment TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DROP POLICY IF EXISTS curriculum_scheme_documents_read ON curriculum_scheme_documents;
CREATE POLICY curriculum_scheme_documents_read ON curriculum_scheme_documents
  FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher', 'director')
    OR (
      app_user_role() = 'teacher'
      AND (status = 'approved' OR uploaded_by = app_user_id())
    )
  );

DROP POLICY IF EXISTS curriculum_scheme_documents_insert ON curriculum_scheme_documents;
CREATE POLICY curriculum_scheme_documents_insert ON curriculum_scheme_documents
  FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher')
    AND uploaded_by = app_user_id()
    AND status = 'pending'
  );

GRANT UPDATE ON curriculum_scheme_documents TO mrs_app;
DROP POLICY IF EXISTS curriculum_scheme_documents_update ON curriculum_scheme_documents;
CREATE POLICY curriculum_scheme_documents_update ON curriculum_scheme_documents
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND uploaded_by <> app_user_id()
    AND status = 'pending'
  )
  WITH CHECK (
    app_user_role() IN ('head_teacher', 'deputy', 'senior_teacher')
    AND uploaded_by <> app_user_id()
    AND status IN ('approved', 'returned')
    AND approved_by = app_user_id()
  );

DROP POLICY IF EXISTS curriculum_sources_insert ON curriculum_sources;
CREATE POLICY curriculum_sources_insert ON curriculum_sources
  FOR INSERT TO mrs_app
  WITH CHECK (
    uploaded_by = app_user_id()
    AND status = 'pending'
    AND app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher')
  );

DROP POLICY IF EXISTS curriculum_sources_select ON curriculum_sources;
CREATE POLICY curriculum_sources_select ON curriculum_sources
  FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'director', 'deputy', 'senior_teacher')
    OR (
      app_user_role() = 'teacher'
      AND (status = 'approved' OR uploaded_by = app_user_id())
    )
  );
