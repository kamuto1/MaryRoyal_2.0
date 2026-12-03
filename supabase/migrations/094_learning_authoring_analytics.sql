-- Reusable teacher question banks and assignment rubrics.
CREATE TABLE IF NOT EXISTS learning_question_bank_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES subjects(id),
  grade INTEGER NOT NULL CHECK (grade BETWEEN 1 AND 9),
  topic TEXT NOT NULL DEFAULT '' CHECK (length(topic) <= 180),
  prompt TEXT NOT NULL CHECK (length(btrim(prompt)) BETWEEN 1 AND 4000),
  question_type TEXT NOT NULL CHECK (question_type IN ('multiple_choice', 'true_false', 'short_answer', 'fill_blank', 'multiple_response', 'matching', 'written')),
  options JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(options) = 'array'),
  marks NUMERIC(7,2) NOT NULL CHECK (marks > 0 AND marks <= 100000),
  accepted_answers JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(accepted_answers) = 'array'),
  explanation TEXT NOT NULL DEFAULT '' CHECK (length(explanation) <= 4000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_learning_question_bank_owner_subject
  ON learning_question_bank_items (teacher_id, subject_id, grade, created_at DESC);
ALTER TABLE learning_question_bank_items ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON learning_question_bank_items TO mrs_app;
DROP POLICY IF EXISTS learning_question_bank_owner ON learning_question_bank_items;
CREATE POLICY learning_question_bank_owner ON learning_question_bank_items FOR ALL TO mrs_app
  USING (teacher_id = app_user_id() AND app_user_role() IN ('teacher', 'senior_teacher'))
  WITH CHECK (
    teacher_id = app_user_id()
    AND app_user_role() IN ('teacher', 'senior_teacher')
    AND EXISTS (
      SELECT 1 FROM classes class
      LEFT JOIN class_subjects assignment
        ON assignment.class_id = class.id AND assignment.subject_id = learning_question_bank_items.subject_id
      WHERE class.grade = learning_question_bank_items.grade
        AND (assignment.teacher_id = app_user_id() OR class.class_teacher_id = app_user_id())
    )
  );

CREATE TABLE IF NOT EXISTS learning_assignment_rubric_criteria (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id UUID NOT NULL REFERENCES learning_assignments(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 30),
  title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 180),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  max_marks NUMERIC(7,2) NOT NULL CHECK (max_marks > 0 AND max_marks <= 100000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (assignment_id, position),
  UNIQUE (id, assignment_id)
);
CREATE INDEX IF NOT EXISTS idx_learning_rubric_assignment
  ON learning_assignment_rubric_criteria (assignment_id, position);

CREATE UNIQUE INDEX IF NOT EXISTS idx_learning_submissions_id_assignment
  ON learning_submissions (id, assignment_id);

CREATE TABLE IF NOT EXISTS learning_assignment_rubric_scores (
  assignment_id UUID NOT NULL,
  submission_id UUID NOT NULL,
  criterion_id UUID NOT NULL,
  score NUMERIC(7,2) NOT NULL CHECK (score >= 0),
  feedback TEXT NOT NULL DEFAULT '' CHECK (length(feedback) <= 4000),
  marked_by UUID NOT NULL REFERENCES profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (submission_id, criterion_id),
  CONSTRAINT learning_rubric_score_submission_assignment_fk
    FOREIGN KEY (submission_id, assignment_id)
    REFERENCES learning_submissions (id, assignment_id) ON DELETE CASCADE,
  CONSTRAINT learning_rubric_score_criterion_assignment_fk
    FOREIGN KEY (criterion_id, assignment_id)
    REFERENCES learning_assignment_rubric_criteria (id, assignment_id) ON DELETE CASCADE
);
ALTER TABLE learning_assignment_rubric_criteria ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_assignment_rubric_scores ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON learning_assignment_rubric_criteria TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON learning_assignment_rubric_scores TO mrs_app;

DROP POLICY IF EXISTS learning_rubric_criteria_read ON learning_assignment_rubric_criteria;
CREATE POLICY learning_rubric_criteria_read ON learning_assignment_rubric_criteria FOR SELECT TO mrs_app
  USING (EXISTS (
    SELECT 1 FROM learning_assignments assignment WHERE assignment.id = assignment_id
      AND (assignment.teacher_id = app_user_id()
        OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
        OR EXISTS (
          SELECT 1 FROM learning_submissions submission
          JOIN learning_assignment_results result ON result.submission_id = submission.id
          WHERE submission.assignment_id = assignment.id
            AND submission.learner_id = (SELECT learner.id FROM learners learner WHERE learner.user_id = app_user_id() AND learner.status = 'active' LIMIT 1)
            AND result.released_at IS NOT NULL
        ))
  ));
DROP POLICY IF EXISTS learning_rubric_criteria_teacher_write ON learning_assignment_rubric_criteria;
CREATE POLICY learning_rubric_criteria_teacher_write ON learning_assignment_rubric_criteria FOR ALL TO mrs_app
  USING (EXISTS (
    SELECT 1 FROM learning_assignments assignment WHERE assignment.id = assignment_id
      AND assignment.teacher_id = app_user_id() AND assignment.status = 'draft'
      AND app_user_role() IN ('teacher', 'senior_teacher')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM learning_assignments assignment WHERE assignment.id = assignment_id
      AND assignment.teacher_id = app_user_id() AND assignment.status = 'draft'
      AND app_user_role() IN ('teacher', 'senior_teacher')
  ));

DROP POLICY IF EXISTS learning_rubric_scores_staff_read ON learning_assignment_rubric_scores;
CREATE POLICY learning_rubric_scores_staff_read ON learning_assignment_rubric_scores FOR SELECT TO mrs_app
  USING (EXISTS (
    SELECT 1 FROM learning_assignments assignment WHERE assignment.id = assignment_id
      AND (assignment.teacher_id = app_user_id()
        OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
        OR EXISTS (
          SELECT 1 FROM learning_submissions submission
          JOIN learning_assignment_results result ON result.submission_id = submission.id
          WHERE submission.id = submission_id
            AND submission.assignment_id = assignment.id
            AND submission.learner_id = (SELECT learner.id FROM learners learner WHERE learner.user_id = app_user_id() AND learner.status = 'active' LIMIT 1)
            AND result.released_at IS NOT NULL
        ))
  ));
DROP POLICY IF EXISTS learning_rubric_scores_teacher_write ON learning_assignment_rubric_scores;
CREATE POLICY learning_rubric_scores_teacher_write ON learning_assignment_rubric_scores FOR ALL TO mrs_app
  USING (EXISTS (
    SELECT 1 FROM learning_assignments assignment WHERE assignment.id = assignment_id
      AND assignment.teacher_id = app_user_id() AND app_user_role() IN ('teacher', 'senior_teacher')
  ))
  WITH CHECK (
    marked_by = app_user_id()
    AND EXISTS (
      SELECT 1 FROM learning_assignments assignment WHERE assignment.id = assignment_id
        AND assignment.teacher_id = app_user_id() AND app_user_role() IN ('teacher', 'senior_teacher')
    )
    AND EXISTS (
      SELECT 1 FROM learning_assignment_rubric_criteria criterion
      WHERE criterion.id = criterion_id AND criterion.assignment_id = assignment_id
        AND score <= criterion.max_marks
    )
  );
