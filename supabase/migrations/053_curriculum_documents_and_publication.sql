CREATE TABLE IF NOT EXISTS curriculum_scheme_documents (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  grade INTEGER NOT NULL CHECK (grade BETWEEN 0 AND 9),
  subject TEXT NOT NULL CHECK (btrim(subject) <> ''),
  term INTEGER NOT NULL CHECK (term BETWEEN 1 AND 3),
  year INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  title TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_path TEXT NOT NULL UNIQUE,
  file_hash TEXT NOT NULL,
  file_size BIGINT NOT NULL CHECK (file_size > 0),
  uploaded_by UUID NOT NULL REFERENCES profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_curriculum_scheme_documents_hash
  ON curriculum_scheme_documents (grade, LOWER(subject), term, year, file_hash);
CREATE INDEX IF NOT EXISTS idx_curriculum_scheme_documents_filter
  ON curriculum_scheme_documents (grade, LOWER(subject), term, year);

ALTER TABLE curriculum_scheme_documents ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON curriculum_scheme_documents TO mrs_app;

DROP POLICY IF EXISTS curriculum_scheme_documents_read ON curriculum_scheme_documents;
CREATE POLICY curriculum_scheme_documents_read ON curriculum_scheme_documents
  FOR SELECT TO mrs_app
  USING (app_user_role() IN ('teacher', 'senior_teacher', 'head_teacher', 'deputy', 'director', 'developer'));
DROP POLICY IF EXISTS curriculum_scheme_documents_insert ON curriculum_scheme_documents;
CREATE POLICY curriculum_scheme_documents_insert ON curriculum_scheme_documents
  FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() = 'developer' AND uploaded_by = app_user_id());

UPDATE curriculum_sources source
SET uploaded_by_role = profile.role
FROM profiles profile
WHERE source.uploaded_by = profile.id
  AND source.uploaded_by_role IS NULL;

DROP POLICY IF EXISTS curriculum_sources_select ON curriculum_sources;
CREATE POLICY curriculum_sources_select ON curriculum_sources FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'director', 'deputy', 'senior_teacher')
    OR (
      app_user_role() = 'teacher'
      AND (
        status = 'approved'
        OR uploaded_by = app_user_id()
        OR (source_type = 'official_kicd' AND uploaded_by_role = 'developer')
      )
    )
  );

DROP POLICY IF EXISTS curriculum_sources_insert ON curriculum_sources;
CREATE POLICY curriculum_sources_insert ON curriculum_sources FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() = 'developer'
    AND uploaded_by = app_user_id()
    AND status = 'pending'
    AND source_type IN ('official_kicd', 'school_design', 'school_scheme')
  );
