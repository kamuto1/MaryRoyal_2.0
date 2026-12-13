-- Teacher assignments, learner submissions, and released academic results.
-- Assignment recipients are snapshotted at publish time so later class changes
-- do not rewrite who was assigned the work.

CREATE TABLE IF NOT EXISTS learning_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id UUID NOT NULL REFERENCES profiles(id),
  class_id UUID NOT NULL REFERENCES classes(id),
  subject_id UUID NOT NULL REFERENCES subjects(id),
  curriculum_item_id UUID REFERENCES curriculum_items(id),
  title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 180),
  instructions TEXT NOT NULL CHECK (length(btrim(instructions)) BETWEEN 1 AND 12000),
  assignment_type TEXT NOT NULL DEFAULT 'homework'
    CHECK (assignment_type IN ('homework', 'classwork', 'project', 'revision', 'assessment')),
  academic_year INTEGER NOT NULL CHECK (academic_year BETWEEN 2000 AND 2100),
  term INTEGER NOT NULL CHECK (term BETWEEN 1 AND 3),
  max_marks NUMERIC(7,2) NOT NULL DEFAULT 100 CHECK (max_marks > 0 AND max_marks <= 100000),
  due_at TIMESTAMPTZ,
  youtube_video_id TEXT CHECK (youtube_video_id IS NULL OR youtube_video_id ~ '^[A-Za-z0-9_-]{11}$'),
  youtube_reviewed_by UUID REFERENCES profiles(id),
  youtube_reviewed_at TIMESTAMPTZ,
  auto_mark BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  results_release TEXT NOT NULL DEFAULT 'after_review'
    CHECK (results_release IN ('immediate', 'after_review')),
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_learning_assignments_teacher
  ON learning_assignments (teacher_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_learning_assignments_class_due
  ON learning_assignments (class_id, due_at, status);
CREATE INDEX IF NOT EXISTS idx_learning_assignments_outcome
  ON learning_assignments (curriculum_item_id, academic_year, term);

CREATE TABLE IF NOT EXISTS learning_assignment_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id UUID NOT NULL REFERENCES learning_assignments(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 100),
  prompt TEXT NOT NULL CHECK (length(btrim(prompt)) BETWEEN 1 AND 4000),
  question_type TEXT NOT NULL CHECK (question_type IN ('multiple_choice', 'true_false', 'short_answer', 'fill_blank', 'multiple_response', 'matching', 'written')),
  options JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(options) = 'array'),
  marks NUMERIC(7,2) NOT NULL CHECK (marks > 0 AND marks <= 100000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (assignment_id, position)
);

CREATE INDEX IF NOT EXISTS idx_learning_questions_assignment
  ON learning_assignment_questions (assignment_id, position);

-- Kept separate from learner-readable question text. No learner role can read
-- answer keys through PostgreSQL, even if a route accidentally selects *.
CREATE TABLE IF NOT EXISTS learning_assignment_answer_keys (
  question_id UUID PRIMARY KEY REFERENCES learning_assignment_questions(id) ON DELETE CASCADE,
  accepted_answers JSONB NOT NULL CHECK (jsonb_typeof(accepted_answers) = 'array'),
  explanation TEXT NOT NULL DEFAULT '' CHECK (length(explanation) <= 4000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS learning_assignment_recipients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id UUID NOT NULL REFERENCES learning_assignments(id) ON DELETE CASCADE,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'assigned'
    CHECK (status IN ('assigned', 'opened', 'in_progress', 'submitted', 'late', 'awaiting_marking', 'auto_marked', 'teacher_marked', 'returned')),
  opened_at TIMESTAMPTZ,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (assignment_id, learner_id)
);

CREATE INDEX IF NOT EXISTS idx_learning_recipients_learner_status
  ON learning_assignment_recipients (learner_id, status, assigned_at DESC);

CREATE TABLE IF NOT EXISTS learning_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id UUID NOT NULL REFERENCES learning_assignments(id) ON DELETE CASCADE,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  answer_text TEXT NOT NULL DEFAULT '' CHECK (length(answer_text) <= 30000),
  answers JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(answers) = 'object'),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('draft', 'submitted', 'late', 'awaiting_marking', 'auto_marked', 'teacher_marked', 'returned')),
  auto_score NUMERIC(7,2) CHECK (auto_score IS NULL OR auto_score >= 0),
  auto_feedback TEXT NOT NULL DEFAULT '' CHECK (length(auto_feedback) <= 12000),
  submitted_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (assignment_id, learner_id)
);

CREATE INDEX IF NOT EXISTS idx_learning_submissions_assignment_status
  ON learning_submissions (assignment_id, status, submitted_at);

CREATE TABLE IF NOT EXISTS learning_submission_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id UUID NOT NULL REFERENCES learning_submissions(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  answer_text TEXT NOT NULL DEFAULT '',
  answers JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(answers) = 'object'),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (submission_id, version)
);

CREATE TABLE IF NOT EXISTS learning_assignment_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id UUID NOT NULL REFERENCES learning_submissions(id),
  learner_id UUID NOT NULL REFERENCES learners(id),
  assignment_id UUID NOT NULL REFERENCES learning_assignments(id),
  class_id UUID NOT NULL REFERENCES classes(id),
  subject_id UUID NOT NULL REFERENCES subjects(id),
  curriculum_item_id UUID REFERENCES curriculum_items(id),
  version INTEGER NOT NULL CHECK (version > 0),
  academic_year INTEGER NOT NULL CHECK (academic_year BETWEEN 2000 AND 2100),
  term INTEGER NOT NULL CHECK (term BETWEEN 1 AND 3),
  score NUMERIC(7,2) NOT NULL CHECK (score >= 0),
  max_marks NUMERIC(7,2) NOT NULL CHECK (max_marks > 0),
  percentage NUMERIC(5,2) NOT NULL CHECK (percentage BETWEEN 0 AND 100),
  feedback TEXT NOT NULL DEFAULT '' CHECK (length(feedback) <= 12000),
  marking_method TEXT NOT NULL CHECK (marking_method IN ('automatic', 'teacher')),
  marked_by UUID REFERENCES profiles(id),
  released_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (submission_id, version)
);

CREATE OR REPLACE FUNCTION app_validate_learning_result()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, extensions AS $$
DECLARE
  submission_row learning_submissions%ROWTYPE;
  assignment_row learning_assignments%ROWTYPE;
BEGIN
  SELECT * INTO submission_row FROM learning_submissions WHERE id = NEW.submission_id;
  SELECT * INTO assignment_row FROM learning_assignments WHERE id = NEW.assignment_id;
  IF submission_row.id IS NULL OR assignment_row.id IS NULL
     OR submission_row.assignment_id <> NEW.assignment_id
     OR submission_row.learner_id <> NEW.learner_id
     OR assignment_row.class_id <> NEW.class_id
     OR assignment_row.subject_id <> NEW.subject_id
     OR assignment_row.curriculum_item_id IS DISTINCT FROM NEW.curriculum_item_id
     OR assignment_row.academic_year <> NEW.academic_year
     OR assignment_row.term <> NEW.term
     OR assignment_row.max_marks <> NEW.max_marks
     OR NEW.score > NEW.max_marks
     OR NEW.percentage <> ROUND((NEW.score / NEW.max_marks) * 100, 2) THEN
    RAISE EXCEPTION 'Learning result fields must match the submitted assignment';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS learning_result_validate ON learning_assignment_results;
CREATE TRIGGER learning_result_validate
  BEFORE INSERT OR UPDATE ON learning_assignment_results
  FOR EACH ROW EXECUTE FUNCTION app_validate_learning_result();

-- Store the academic period on each result so history stays stable after a
-- learner changes class or grade.
CREATE INDEX IF NOT EXISTS idx_learning_results_learner_term
  ON learning_assignment_results (learner_id, academic_year DESC, term DESC);
CREATE INDEX IF NOT EXISTS idx_learning_results_subject_period
  ON learning_assignment_results (learner_id, subject_id, academic_year DESC, term DESC);

-- These SECURITY DEFINER helpers return only boolean authorization answers.
-- They avoid recursive RLS when assignment, recipient, and submission policies
-- need to verify each other's relationships.
CREATE OR REPLACE FUNCTION app_learning_teacher_owns_assignment(target_assignment UUID, target_user UUID)
RETURNS BOOLEAN LANGUAGE SQL SECURITY DEFINER STABLE
SET search_path = public, extensions AS $$
  SELECT EXISTS (
    SELECT 1 FROM learning_assignments
    WHERE id = target_assignment AND teacher_id = target_user
  );
$$;

CREATE OR REPLACE FUNCTION app_learning_learner_has_assignment(target_assignment UUID, target_user UUID)
RETURNS BOOLEAN LANGUAGE SQL SECURITY DEFINER STABLE
SET search_path = public, extensions AS $$
  SELECT EXISTS (
    SELECT 1
    FROM learning_assignment_recipients recipient
    JOIN learners learner ON learner.id = recipient.learner_id
    JOIN learning_assignments assignment ON assignment.id = recipient.assignment_id
    WHERE recipient.assignment_id = target_assignment
      AND learner.user_id = target_user
      AND assignment.status = 'published'
  );
$$;

REVOKE ALL ON FUNCTION app_learning_teacher_owns_assignment(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_learning_learner_has_assignment(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_learning_teacher_owns_assignment(UUID, UUID) TO mrs_app;
GRANT EXECUTE ON FUNCTION app_learning_learner_has_assignment(UUID, UUID) TO mrs_app;

ALTER TABLE learning_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_assignment_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_assignment_answer_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_assignment_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_submission_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_assignment_results ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON learning_assignments TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON learning_assignment_questions TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON learning_assignment_answer_keys TO mrs_app;
GRANT SELECT, INSERT, UPDATE ON learning_assignment_recipients TO mrs_app;
GRANT SELECT, INSERT, UPDATE ON learning_submissions TO mrs_app;
GRANT SELECT, INSERT ON learning_submission_versions TO mrs_app;
GRANT SELECT, INSERT ON learning_assignment_results TO mrs_app;

DROP POLICY IF EXISTS learning_assignments_read ON learning_assignments;
CREATE POLICY learning_assignments_read ON learning_assignments FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR teacher_id = app_user_id()
    OR app_learning_learner_has_assignment(id, app_user_id())
  );

DROP POLICY IF EXISTS learning_assignments_teacher_write ON learning_assignments;
CREATE POLICY learning_assignments_teacher_write ON learning_assignments FOR ALL TO mrs_app
  USING (
    teacher_id = app_user_id()
    AND app_user_role() IN ('teacher', 'senior_teacher')
    AND app_can_teach_subject(class_id, subject_id)
  )
  WITH CHECK (
    teacher_id = app_user_id()
    AND app_user_role() IN ('teacher', 'senior_teacher')
    AND app_can_teach_subject(class_id, subject_id)
  );

DROP POLICY IF EXISTS learning_questions_read ON learning_assignment_questions;
CREATE POLICY learning_questions_read ON learning_assignment_questions FOR SELECT TO mrs_app
  USING (
    EXISTS (
      SELECT 1 FROM learning_assignments assignment
      WHERE assignment.id = assignment_id
        AND (
          assignment.teacher_id = app_user_id()
          OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
          OR app_learning_learner_has_assignment(assignment.id, app_user_id())
        )
    )
  );
DROP POLICY IF EXISTS learning_questions_teacher_write ON learning_assignment_questions;
CREATE POLICY learning_questions_teacher_write ON learning_assignment_questions FOR ALL TO mrs_app
  USING (EXISTS (
    SELECT 1 FROM learning_assignments assignment
    WHERE assignment.id = assignment_id AND assignment.teacher_id = app_user_id()
      AND assignment.status = 'draft'
      AND app_user_role() IN ('teacher', 'senior_teacher')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM learning_assignments assignment
    WHERE assignment.id = assignment_id AND assignment.teacher_id = app_user_id()
      AND assignment.status = 'draft'
      AND app_user_role() IN ('teacher', 'senior_teacher')
  ));

DROP POLICY IF EXISTS learning_answer_keys_teacher_only ON learning_assignment_answer_keys;
CREATE POLICY learning_answer_keys_teacher_only ON learning_assignment_answer_keys FOR ALL TO mrs_app
  USING (EXISTS (
    SELECT 1 FROM learning_assignment_questions question
    JOIN learning_assignments assignment ON assignment.id = question.assignment_id
    WHERE question.id = question_id
      AND (app_learning_teacher_owns_assignment(assignment.id, app_user_id()) OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy'))
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM learning_assignment_questions question
    JOIN learning_assignments assignment ON assignment.id = question.assignment_id
    WHERE question.id = question_id
      AND app_learning_teacher_owns_assignment(assignment.id, app_user_id())
      AND assignment.status = 'draft'
      AND app_user_role() IN ('teacher', 'senior_teacher')
  ));

DROP POLICY IF EXISTS learning_recipients_read ON learning_assignment_recipients;
CREATE POLICY learning_recipients_read ON learning_assignment_recipients FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR app_learning_teacher_owns_assignment(assignment_id, app_user_id())
    OR EXISTS (
      SELECT 1 FROM learners learner
      WHERE learner.id = learner_id AND learner.user_id = app_user_id()
    )
  );
DROP POLICY IF EXISTS learning_recipients_teacher_write ON learning_assignment_recipients;
CREATE POLICY learning_recipients_teacher_write ON learning_assignment_recipients FOR ALL TO mrs_app
  USING (EXISTS (
    SELECT 1 FROM learning_assignments assignment
    WHERE assignment.id = assignment_id AND assignment.teacher_id = app_user_id()
      AND app_user_role() IN ('teacher', 'senior_teacher')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM learning_assignments assignment
    WHERE assignment.id = assignment_id AND assignment.teacher_id = app_user_id()
      AND app_user_role() IN ('teacher', 'senior_teacher')
  ));
DROP POLICY IF EXISTS learning_recipients_learner_update ON learning_assignment_recipients;
CREATE POLICY learning_recipients_learner_update ON learning_assignment_recipients FOR UPDATE TO mrs_app
  USING (app_is_own_learner(learner_id) AND status IN ('assigned', 'opened', 'in_progress'))
  WITH CHECK (app_is_own_learner(learner_id) AND status IN ('opened', 'in_progress', 'submitted', 'late', 'auto_marked', 'awaiting_marking'));

DROP POLICY IF EXISTS learning_submissions_read ON learning_submissions;
CREATE POLICY learning_submissions_read ON learning_submissions FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR EXISTS (
      SELECT 1 FROM learners learner
      WHERE learner.id = learner_id AND learner.user_id = app_user_id()
    )
    OR EXISTS (
      SELECT 1 FROM learning_assignments assignment
      WHERE assignment.id = assignment_id AND assignment.teacher_id = app_user_id()
    )
  );
DROP POLICY IF EXISTS learning_submissions_learner_insert ON learning_submissions;
CREATE POLICY learning_submissions_learner_insert ON learning_submissions FOR INSERT TO mrs_app
  WITH CHECK (
    app_learning_learner_has_assignment(assignment_id, app_user_id())
    AND app_is_own_learner(learner_id)
  );

DROP POLICY IF EXISTS learning_submissions_learner_update ON learning_submissions;
CREATE POLICY learning_submissions_learner_update ON learning_submissions FOR UPDATE TO mrs_app
  USING (app_is_own_learner(learner_id) AND status IN ('draft', 'submitted', 'late', 'returned', 'awaiting_marking', 'auto_marked', 'teacher_marked'))
  WITH CHECK (app_is_own_learner(learner_id) AND status IN ('draft', 'submitted', 'late', 'returned', 'awaiting_marking', 'auto_marked', 'teacher_marked'));
DROP POLICY IF EXISTS learning_submissions_teacher_update ON learning_submissions;
CREATE POLICY learning_submissions_teacher_update ON learning_submissions FOR UPDATE TO mrs_app
  USING (app_learning_teacher_owns_assignment(assignment_id, app_user_id()) AND app_user_role() IN ('teacher', 'senior_teacher'))
  WITH CHECK (app_learning_teacher_owns_assignment(assignment_id, app_user_id()) AND app_user_role() IN ('teacher', 'senior_teacher'));

DROP POLICY IF EXISTS learning_versions_read ON learning_submission_versions;
CREATE POLICY learning_versions_read ON learning_submission_versions FOR SELECT TO mrs_app
  USING (EXISTS (
    SELECT 1 FROM learning_submissions submission
    WHERE submission.id = submission_id
  ));
DROP POLICY IF EXISTS learning_versions_learner_insert ON learning_submission_versions;
CREATE POLICY learning_versions_learner_insert ON learning_submission_versions FOR INSERT TO mrs_app
  WITH CHECK (EXISTS (
    SELECT 1 FROM learning_submissions submission
    WHERE submission.id = submission_id AND app_is_own_learner(submission.learner_id)
  ));

DROP POLICY IF EXISTS learning_results_read ON learning_assignment_results;
CREATE POLICY learning_results_read ON learning_assignment_results FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR app_is_own_learner(learner_id)
    OR EXISTS (
      SELECT 1 FROM learners learner
      JOIN learner_guardians link ON link.learner_id = learner.id
      JOIN guardians guardian ON guardian.id = link.guardian_id
      WHERE learner.id = learning_assignment_results.learner_id AND guardian.user_id = app_user_id()
    )
    OR app_learning_teacher_owns_assignment(assignment_id, app_user_id())
  );
DROP POLICY IF EXISTS learning_results_insert ON learning_assignment_results;
CREATE POLICY learning_results_insert ON learning_assignment_results FOR INSERT TO mrs_app
  WITH CHECK (
    (app_learning_teacher_owns_assignment(assignment_id, app_user_id())
      AND app_user_role() IN ('teacher', 'senior_teacher')
      AND marked_by = app_user_id())
    OR (app_is_own_learner(learner_id)
      AND app_user_role() = 'learner'
      AND marked_by IS NULL
      AND marking_method = 'automatic'
      AND EXISTS (
        SELECT 1 FROM learning_assignments assignment
        WHERE assignment.id = assignment_id
          AND assignment.auto_mark = TRUE
          AND assignment.results_release = 'immediate'
      ))
  );
