CREATE TABLE school_academic_years (
  school_year INTEGER PRIMARY KEY CHECK (school_year BETWEEN 2020 AND 2100),
  auto_promote BOOLEAN NOT NULL DEFAULT FALSE,
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE school_academic_terms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_year INTEGER NOT NULL REFERENCES school_academic_years(school_year) ON DELETE CASCADE,
  term INTEGER NOT NULL CHECK (term BETWEEN 1 AND 3),
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'current', 'completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (starts_on <= ends_on),
  UNIQUE (school_year, term)
);

CREATE INDEX idx_school_academic_terms_dates
  ON school_academic_terms (starts_on, ends_on);

CREATE TABLE learner_promotion_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE RESTRICT,
  school_year INTEGER NOT NULL REFERENCES school_academic_years(school_year) ON DELETE RESTRICT,
  from_class_id UUID REFERENCES classes(id) ON DELETE SET NULL,
  to_class_id UUID REFERENCES classes(id) ON DELETE SET NULL,
  from_grade INTEGER,
  to_grade INTEGER,
  outcome TEXT NOT NULL CHECK (outcome IN ('promoted', 'graduated', 'needs_placement')),
  detail TEXT,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (learner_id, school_year)
);

CREATE INDEX idx_learner_promotion_records_year_outcome
  ON learner_promotion_records (school_year, outcome);

ALTER TABLE school_academic_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_academic_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE learner_promotion_records ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON school_academic_years TO mrs_app;
GRANT SELECT, INSERT, UPDATE ON school_academic_terms TO mrs_app;
GRANT SELECT ON learner_promotion_records TO mrs_app;

CREATE POLICY school_academic_years_read
  ON school_academic_years FOR SELECT TO mrs_app
  USING (app_user_role() <> 'anonymous');

CREATE POLICY school_academic_years_manage
  ON school_academic_years FOR ALL TO mrs_app
  USING (app_user_role() IN ('director', 'head_teacher', 'deputy'))
  WITH CHECK (app_user_role() IN ('director', 'head_teacher', 'deputy'));

CREATE POLICY school_academic_terms_read
  ON school_academic_terms FOR SELECT TO mrs_app
  USING (app_user_role() <> 'anonymous');

CREATE POLICY school_academic_terms_manage
  ON school_academic_terms FOR ALL TO mrs_app
  USING (app_user_role() IN ('director', 'head_teacher', 'deputy'))
  WITH CHECK (app_user_role() IN ('director', 'head_teacher', 'deputy'));

CREATE POLICY learner_promotion_records_read
  ON learner_promotion_records FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy'));
