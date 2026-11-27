CREATE TABLE IF NOT EXISTS curriculum_schemes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  source_id UUID NOT NULL UNIQUE REFERENCES curriculum_sources(id) ON DELETE RESTRICT,
  grade INTEGER NOT NULL CHECK (grade BETWEEN 0 AND 9),
  subject TEXT NOT NULL,
  year INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  title TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_hash TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL CHECK (version > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  uploaded_by UUID NOT NULL REFERENCES profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (grade, subject, year, version)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_curriculum_schemes_active
  ON curriculum_schemes (grade, LOWER(subject), year)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_curriculum_schemes_status
  ON curriculum_schemes (status, grade, year);

CREATE TABLE IF NOT EXISTS curriculum_lessons (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  scheme_id UUID NOT NULL REFERENCES curriculum_schemes(id) ON DELETE CASCADE,
  lesson_id TEXT NOT NULL,
  term INTEGER NOT NULL CHECK (term BETWEEN 1 AND 3),
  year INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  week INTEGER NOT NULL CHECK (week BETWEEN 1 AND 52),
  lesson_no INTEGER NOT NULL CHECK (lesson_no > 0),
  lesson_type TEXT NOT NULL CHECK (lesson_type IN ('teaching', 'assessment')),
  strand TEXT NOT NULL,
  sub_strand TEXT NOT NULL,
  outcomes TEXT NOT NULL,
  key_questions TEXT NOT NULL DEFAULT '',
  competencies TEXT NOT NULL DEFAULT '',
  values_text TEXT NOT NULL DEFAULT '',
  learning_experiences TEXT NOT NULL,
  resources TEXT NOT NULL DEFAULT '',
  assessment TEXT NOT NULL,
  source_text TEXT NOT NULL,
  search_vector TSVECTOR GENERATED ALWAYS AS (
    to_tsvector(
      'english',
      COALESCE(lesson_id, '') || ' ' || COALESCE(strand, '') || ' ' ||
      COALESCE(sub_strand, '') || ' ' || COALESCE(outcomes, '') || ' ' ||
      COALESCE(key_questions, '') || ' ' || COALESCE(competencies, '') || ' ' ||
      COALESCE(values_text, '') || ' ' || COALESCE(learning_experiences, '') || ' ' ||
      COALESCE(resources, '') || ' ' || COALESCE(assessment, '') || ' ' ||
      COALESCE(source_text, '')
    )
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (scheme_id, lesson_id)
);

CREATE INDEX IF NOT EXISTS idx_curriculum_lessons_scheme_term_week
  ON curriculum_lessons (scheme_id, term, week, lesson_no);
CREATE INDEX IF NOT EXISTS idx_curriculum_lessons_search
  ON curriculum_lessons USING GIN (search_vector);

ALTER TABLE curriculum_schemes ENABLE ROW LEVEL SECURITY;
ALTER TABLE curriculum_lessons ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON curriculum_schemes TO mrs_app;
GRANT SELECT, INSERT, UPDATE ON curriculum_lessons TO mrs_app;

DROP POLICY IF EXISTS curriculum_schemes_read ON curriculum_schemes;
CREATE POLICY curriculum_schemes_read ON curriculum_schemes FOR SELECT TO mrs_app
  USING (
    app_user_role() = 'developer'
    OR (
      status = 'active'
      AND app_user_role() IN ('teacher', 'senior_teacher', 'deputy', 'head_teacher', 'director')
    )
  );
DROP POLICY IF EXISTS curriculum_schemes_write ON curriculum_schemes;
CREATE POLICY curriculum_schemes_write ON curriculum_schemes FOR ALL TO mrs_app
  USING (app_user_role() = 'developer')
  WITH CHECK (app_user_role() = 'developer');

DROP POLICY IF EXISTS curriculum_lessons_read ON curriculum_lessons;
CREATE POLICY curriculum_lessons_read ON curriculum_lessons FOR SELECT TO mrs_app
  USING (
    EXISTS (
      SELECT 1 FROM curriculum_schemes cs
      WHERE cs.id = scheme_id
        AND (
          app_user_role() = 'developer'
          OR (
            cs.status = 'active'
            AND app_user_role() IN ('teacher', 'senior_teacher', 'deputy', 'head_teacher', 'director')
          )
        )
    )
  );
DROP POLICY IF EXISTS curriculum_lessons_write ON curriculum_lessons;
CREATE POLICY curriculum_lessons_write ON curriculum_lessons FOR ALL TO mrs_app
  USING (app_user_role() = 'developer')
  WITH CHECK (app_user_role() = 'developer');
