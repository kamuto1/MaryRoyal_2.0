-- DEC-048/DEC-049: teaching roles upload designs and schemes; HT/ST/Deputy
-- verify someone else's upload. Developers upload official KICD documents only.
ALTER TABLE curriculum_sources
  ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'school_design',
  ADD COLUMN IF NOT EXISTS verified_by UUID REFERENCES profiles(id),
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;

DROP POLICY IF EXISTS curriculum_sources_insert ON curriculum_sources;
CREATE POLICY curriculum_sources_insert ON curriculum_sources FOR INSERT TO mrs_app
  WITH CHECK (
    uploaded_by = app_user_id()
    AND status = 'pending'
    AND (
      (app_user_role() = 'developer' AND source_type = 'official_kicd')
      OR (app_user_role() IN ('teacher','senior_teacher','deputy','head_teacher')
          AND source_type IN ('school_design','school_scheme'))
    )
  );

DROP POLICY IF EXISTS curriculum_sources_update ON curriculum_sources;
CREATE POLICY curriculum_sources_update ON curriculum_sources FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer','head_teacher')
    OR (app_user_role() IN ('teacher','senior_teacher','deputy') AND uploaded_by = app_user_id() AND status <> 'approved')
  )
  WITH CHECK (
    verified_by IS NULL OR verified_by <> uploaded_by
    OR app_user_role() IN ('developer','head_teacher')
  );

DROP POLICY IF EXISTS curriculum_candidates_insert ON curriculum_candidates;
CREATE POLICY curriculum_candidates_insert ON curriculum_candidates FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('developer','head_teacher')
    OR (app_user_role() IN ('teacher','senior_teacher','deputy')
        AND app_owns_curriculum_source(source_id))
  );

DROP POLICY IF EXISTS curriculum_candidates_update ON curriculum_candidates;
CREATE POLICY curriculum_candidates_update ON curriculum_candidates FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer','head_teacher')
    OR (app_user_role() IN ('senior_teacher','deputy')
        AND EXISTS (SELECT 1 FROM curriculum_sources s WHERE s.id = source_id AND s.verified_by = app_user_id()))
  );

DROP POLICY IF EXISTS curriculum_candidates_delete ON curriculum_candidates;
CREATE POLICY curriculum_candidates_delete ON curriculum_candidates FOR DELETE TO mrs_app
  USING (
    app_user_role() IN ('developer','head_teacher')
    OR (app_user_role() IN ('teacher','senior_teacher','deputy')
        AND app_owns_curriculum_source(source_id) AND status = 'pending')
  );
