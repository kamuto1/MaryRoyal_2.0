-- 013: Curriculum upload approval gate, password-reset flag, upload RLS.
-- Owner defaults: Developer cannot upload designs; only Head Teacher approves
-- uploads; uploads start Pending and stay hidden from teachers until approved.

ALTER TABLE curriculum_sources
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES profiles(id),
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION app_owns_curriculum_source(p_source UUID)
RETURNS BOOLEAN LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM curriculum_sources s
    WHERE s.id = p_source AND s.uploaded_by = app_user_id()
  );
$$;

-- A teacher may see only approved sources, plus their own pending uploads.
DROP POLICY IF EXISTS curriculum_sources_access ON curriculum_sources;
CREATE POLICY curriculum_sources_select ON curriculum_sources FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('head_teacher', 'director', 'developer')
    OR (app_user_role() IN ('teacher', 'senior_teacher', 'deputy')
        AND (status = 'approved' OR uploaded_by = app_user_id()))
  );
CREATE POLICY curriculum_sources_insert ON curriculum_sources FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('teacher', 'senior_teacher', 'deputy', 'head_teacher', 'director')
    AND uploaded_by = app_user_id()
    AND status = 'pending'
  );
CREATE POLICY curriculum_sources_update ON curriculum_sources FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('head_teacher', 'director'))
  WITH CHECK (app_user_role() IN ('head_teacher', 'director'));

-- Extraction may be run by the uploader or by curriculum reviewers.
DROP POLICY IF EXISTS curriculum_candidates_access ON curriculum_candidates;
CREATE POLICY curriculum_candidates_select ON curriculum_candidates FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('head_teacher', 'director', 'developer')
    OR (app_user_role() IN ('teacher', 'senior_teacher', 'deputy')
        AND app_owns_curriculum_source(source_id))
  );
CREATE POLICY curriculum_candidates_insert ON curriculum_candidates FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('teacher', 'senior_teacher', 'deputy', 'head_teacher', 'director')
    AND app_owns_curriculum_source(source_id)
  );
CREATE POLICY curriculum_candidates_update ON curriculum_candidates FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('head_teacher', 'director'))
  WITH CHECK (app_user_role() IN ('head_teacher', 'director'));

CREATE INDEX IF NOT EXISTS idx_curriculum_sources_status ON curriculum_sources(status);
