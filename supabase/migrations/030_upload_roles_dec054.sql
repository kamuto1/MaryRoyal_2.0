-- DEC-054: teachers see designs but cannot upload. Only Dev/HT/Deputy/ST upload.
DROP POLICY IF EXISTS curriculum_sources_insert ON curriculum_sources;
CREATE POLICY curriculum_sources_insert ON curriculum_sources FOR INSERT TO mrs_app
  WITH CHECK (
    uploaded_by = app_user_id()
    AND status = 'pending'
    AND (
      (app_user_role() = 'developer' AND source_type = 'official_kicd')
      OR (app_user_role() IN ('head_teacher','deputy','senior_teacher')
          AND source_type IN ('school_design','school_scheme'))
    )
  );

DROP POLICY IF EXISTS curriculum_sources_update ON curriculum_sources;
CREATE POLICY curriculum_sources_update ON curriculum_sources FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer','head_teacher')
    OR (app_user_role() IN ('senior_teacher','deputy') AND status <> 'approved')
  )
  WITH CHECK (
    verified_by IS NULL OR verified_by <> uploaded_by
    OR app_user_role() IN ('developer','head_teacher')
  );

DROP POLICY IF EXISTS curriculum_candidates_insert ON curriculum_candidates;
CREATE POLICY curriculum_candidates_insert ON curriculum_candidates FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('developer','head_teacher')
    OR (app_user_role() IN ('senior_teacher','deputy') AND app_owns_curriculum_source(source_id))
  );

DROP POLICY IF EXISTS curriculum_candidates_delete ON curriculum_candidates;
CREATE POLICY curriculum_candidates_delete ON curriculum_candidates FOR DELETE TO mrs_app
  USING (
    app_user_role() IN ('developer','head_teacher')
    OR (app_user_role() IN ('senior_teacher','deputy')
        AND app_owns_curriculum_source(source_id) AND status = 'pending')
  );

DROP POLICY IF EXISTS kicd_processing_log_insert ON kicd_processing_log;
CREATE POLICY kicd_processing_log_insert ON kicd_processing_log FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('developer','head_teacher')
    OR (app_user_role() IN ('senior_teacher','deputy')
        AND EXISTS (SELECT 1 FROM curriculum_sources cs
                    WHERE cs.id = source_id AND cs.uploaded_by = app_user_id()))
  );
