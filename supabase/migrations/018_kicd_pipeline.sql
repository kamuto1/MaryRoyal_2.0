-- 018: KICD pipeline provenance, processing state and extraction metadata.
-- Permission defaults (owner):
--   upload           -> developer, head_teacher, deputy only
--   review/approve   -> head_teacher, developer only (deputy and director cannot approve)
--   progress         -> developer/head_teacher/deputy all; director summary;
--                       teacher/senior_teacher own classes; everyone else 403
-- Script approvals are never valid: approval_origin is always set to 'human'
-- by the application when a named reviewer approves.

ALTER TABLE curriculum_sources
  ADD COLUMN IF NOT EXISTS file_hash TEXT,
  ADD COLUMN IF NOT EXISTS term INTEGER,
  ADD COLUMN IF NOT EXISTS year INTEGER,
  ADD COLUMN IF NOT EXISTS processing_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (processing_status IN ('pending', 'processing', 'completed', 'failed')),
  ADD COLUMN IF NOT EXISTS processing_progress INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS processing_error TEXT;

CREATE INDEX IF NOT EXISTS idx_curriculum_sources_hash ON curriculum_sources(file_hash, grade, subject);

ALTER TABLE curriculum_candidates
  ADD COLUMN IF NOT EXISTS key_inquiry_questions TEXT,
  ADD COLUMN IF NOT EXISTS suggested_assessment TEXT,
  ADD COLUMN IF NOT EXISTS learning_resources TEXT,
  ADD COLUMN IF NOT EXISTS extraction_method TEXT NOT NULL DEFAULT 'rule'
    CHECK (extraction_method IN ('rule', 'ai')),
  ADD COLUMN IF NOT EXISTS validation_status TEXT NOT NULL DEFAULT 'valid'
    CHECK (validation_status IN ('valid', 'needs_review', 'rejected')),
  ADD COLUMN IF NOT EXISTS page_range TEXT,
  ADD COLUMN IF NOT EXISTS parent_text TEXT,
  ADD COLUMN IF NOT EXISTS node_number TEXT,
  ADD COLUMN IF NOT EXISTS unplaced BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE curriculum_items
  ADD COLUMN IF NOT EXISTS key_inquiry_questions TEXT,
  ADD COLUMN IF NOT EXISTS suggested_assessment TEXT,
  ADD COLUMN IF NOT EXISTS learning_resources TEXT,
  ADD COLUMN IF NOT EXISTS page_range TEXT;

-- One row per processing step. Auditable and scoped to the source/uploader.
CREATE TABLE IF NOT EXISTS kicd_processing_log (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  source_id UUID NOT NULL REFERENCES curriculum_sources(id) ON DELETE CASCADE,
  page_no INTEGER,
  step TEXT NOT NULL,
  detail TEXT,
  level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warning', 'error')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_kicd_processing_log_source ON kicd_processing_log(source_id, created_at);

ALTER TABLE kicd_processing_log ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON kicd_processing_log TO mrs_app;

DROP POLICY IF EXISTS kicd_processing_log_select ON kicd_processing_log;
CREATE POLICY kicd_processing_log_select ON kicd_processing_log FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'director', 'deputy')
    OR (app_user_role() IN ('teacher', 'senior_teacher')
        AND EXISTS (SELECT 1 FROM curriculum_sources cs
                    WHERE cs.id = source_id AND cs.status = 'approved'))
  );

DROP POLICY IF EXISTS kicd_processing_log_insert ON kicd_processing_log;
CREATE POLICY kicd_processing_log_insert ON kicd_processing_log FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher')
    OR (app_user_role() = 'deputy' AND EXISTS (SELECT 1 FROM curriculum_sources cs
        WHERE cs.id = source_id AND cs.uploaded_by = app_user_id()))
  );

-- --- Upload / review permission matrix ------------------------------------
DROP POLICY IF EXISTS curriculum_sources_select ON curriculum_sources;
CREATE POLICY curriculum_sources_select ON curriculum_sources FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'director', 'deputy')
    OR (app_user_role() IN ('teacher', 'senior_teacher')
        AND (status = 'approved' OR uploaded_by = app_user_id()))
  );

DROP POLICY IF EXISTS curriculum_sources_insert ON curriculum_sources;
CREATE POLICY curriculum_sources_insert ON curriculum_sources FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher', 'deputy')
    AND uploaded_by = app_user_id()
    AND status = 'pending'
  );

-- Deputy may finish processing an own upload but may never approve it.
DROP POLICY IF EXISTS curriculum_sources_update ON curriculum_sources;
CREATE POLICY curriculum_sources_update ON curriculum_sources FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher')
    OR (app_user_role() = 'deputy' AND uploaded_by = app_user_id() AND status <> 'approved')
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher')
    OR (app_user_role() = 'deputy' AND uploaded_by = app_user_id() AND status <> 'approved')
  );

DROP POLICY IF EXISTS curriculum_candidates_select ON curriculum_candidates;
CREATE POLICY curriculum_candidates_select ON curriculum_candidates FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'director', 'deputy')
    OR (app_user_role() IN ('teacher', 'senior_teacher') AND app_owns_curriculum_source(source_id))
  );

DROP POLICY IF EXISTS curriculum_candidates_insert ON curriculum_candidates;
CREATE POLICY curriculum_candidates_insert ON curriculum_candidates FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('developer', 'head_teacher')
    OR (app_user_role() = 'deputy' AND app_owns_curriculum_source(source_id))
  );

DROP POLICY IF EXISTS curriculum_candidates_delete ON curriculum_candidates;
CREATE POLICY curriculum_candidates_delete ON curriculum_candidates FOR DELETE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher')
    OR (app_user_role() = 'deputy' AND app_owns_curriculum_source(source_id))
  );

DROP POLICY IF EXISTS curriculum_candidates_update ON curriculum_candidates;
CREATE POLICY curriculum_candidates_update ON curriculum_candidates FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer', 'head_teacher'))
  WITH CHECK (app_user_role() IN ('developer', 'head_teacher'));
