-- 014: KICD knowledge base with full-text search, plus draft provenance.
-- Chunks are visible only when a Head Teacher has approved that grade/subject.

ALTER TABLE curriculum_items
  ADD COLUMN IF NOT EXISTS source_text TEXT;

CREATE TABLE IF NOT EXISTS curriculum_chunks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  source_id UUID REFERENCES curriculum_sources(id) ON DELETE CASCADE,
  grade INTEGER NOT NULL,
  subject TEXT NOT NULL,
  page_no INTEGER,
  source_text TEXT NOT NULL,
  search_vector TSVECTOR GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(subject, '') || ' ' || coalesce(source_text, ''))
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_curriculum_chunks_fts ON curriculum_chunks USING GIN (search_vector);
CREATE INDEX IF NOT EXISTS idx_curriculum_chunks_grade_subject ON curriculum_chunks(grade, subject, page_no);

ALTER TABLE lesson_plans
  ADD COLUMN IF NOT EXISTS source_label TEXT NOT NULL DEFAULT 'template'
    CHECK (source_label IN ('ai-drafted', 'template', 'manual')),
  ADD COLUMN IF NOT EXISTS learner_id UUID REFERENCES learners(id),
  ADD COLUMN IF NOT EXISTS recommendation_reason TEXT,
  ADD COLUMN IF NOT EXISTS page_references TEXT;

ALTER TABLE lesson_plans
  DROP CONSTRAINT IF EXISTS lesson_plans_source_label_check;
ALTER TABLE lesson_plans
  ADD CONSTRAINT lesson_plans_source_label_check
    CHECK (source_label IN ('ai-drafted', 'template', 'manual'));

CREATE OR REPLACE FUNCTION app_subject_approved(p_grade INTEGER, p_subject TEXT)
RETURNS BOOLEAN LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM curriculum_approvals a
    WHERE a.grade = p_grade AND LOWER(a.subject) = LOWER(p_subject)
      AND a.withdrawn_at IS NULL
  );
$$;

ALTER TABLE curriculum_chunks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS curriculum_chunks_select ON curriculum_chunks;
CREATE POLICY curriculum_chunks_select ON curriculum_chunks FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'head_teacher', 'director', 'deputy')
    OR (app_user_role() IN ('teacher', 'senior_teacher')
        AND app_subject_approved(grade, subject))
  );
DROP POLICY IF EXISTS curriculum_chunks_write ON curriculum_chunks;
CREATE POLICY curriculum_chunks_write ON curriculum_chunks FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer', 'head_teacher', 'director'))
  WITH CHECK (app_user_role() IN ('developer', 'head_teacher', 'director'));
