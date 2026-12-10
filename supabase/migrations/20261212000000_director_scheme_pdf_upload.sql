DROP POLICY IF EXISTS curriculum_scheme_documents_insert ON curriculum_scheme_documents;
CREATE POLICY curriculum_scheme_documents_insert ON curriculum_scheme_documents
  FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher', 'director')
    AND uploaded_by = app_user_id()
    AND status = 'pending'
  );

DROP POLICY IF EXISTS curriculum_scheme_documents_supersede ON curriculum_scheme_documents;
CREATE POLICY curriculum_scheme_documents_supersede ON curriculum_scheme_documents
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher', 'director')
    AND superseded_at IS NULL
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher', 'director')
    AND superseded_at IS NOT NULL
    AND purge_after IS NOT NULL
  );
