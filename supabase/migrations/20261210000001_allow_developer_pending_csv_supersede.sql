DROP POLICY IF EXISTS curriculum_sources_supersede_developer_pending_csv ON curriculum_sources;
CREATE POLICY curriculum_sources_supersede_developer_pending_csv ON curriculum_sources
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() = 'developer'
    AND uploaded_by = app_user_id()
    AND uploaded_by_role = 'developer'
    AND source_type = 'school_scheme'
    AND status = 'pending'
    AND COALESCE(archived, FALSE) = FALSE
  )
  WITH CHECK (
    app_user_role() = 'developer'
    AND uploaded_by = app_user_id()
    AND uploaded_by_role = 'developer'
    AND source_type = 'school_scheme'
    AND status = 'rejected'
    AND archived IS TRUE
    AND archived_reason = 'Superseded by a newer pending curriculum CSV upload'
  );
