-- Verifiers must be able to read and verify another person's pending design,
-- and teaching roles must be able to log processing of their own uploads.
DROP POLICY IF EXISTS curriculum_sources_select ON curriculum_sources;
CREATE POLICY curriculum_sources_select ON curriculum_sources FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'director', 'deputy', 'senior_teacher')
    OR (app_user_role() = 'teacher'
        AND (status = 'approved' OR uploaded_by = app_user_id()))
  );

DROP POLICY IF EXISTS curriculum_sources_update ON curriculum_sources;
CREATE POLICY curriculum_sources_update ON curriculum_sources FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher')
    OR (app_user_role() IN ('senior_teacher', 'deputy') AND status <> 'approved')
    OR (app_user_role() = 'teacher' AND uploaded_by = app_user_id() AND status <> 'approved')
  )
  WITH CHECK (
    verified_by IS NULL OR verified_by <> uploaded_by
    OR app_user_role() IN ('developer', 'head_teacher')
  );

DROP POLICY IF EXISTS curriculum_candidates_select ON curriculum_candidates;
CREATE POLICY curriculum_candidates_select ON curriculum_candidates FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'director', 'deputy', 'senior_teacher')
    OR (app_user_role() = 'teacher' AND app_owns_curriculum_source(source_id))
  );

DROP POLICY IF EXISTS kicd_processing_log_insert ON kicd_processing_log;
CREATE POLICY kicd_processing_log_insert ON kicd_processing_log FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher')
    OR (app_user_role() IN ('teacher', 'senior_teacher', 'deputy')
        AND EXISTS (SELECT 1 FROM curriculum_sources cs
                    WHERE cs.id = source_id AND cs.uploaded_by = app_user_id()))
  );

DROP POLICY IF EXISTS kicd_processing_log_select ON kicd_processing_log;
CREATE POLICY kicd_processing_log_select ON kicd_processing_log FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'director', 'deputy', 'senior_teacher')
    OR (app_user_role() = 'teacher'
        AND EXISTS (SELECT 1 FROM curriculum_sources cs
                    WHERE cs.id = source_id
                      AND (cs.status = 'approved' OR cs.uploaded_by = app_user_id())))
  );
