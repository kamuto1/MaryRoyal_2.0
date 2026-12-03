-- Expand the independent learning course review audience, enforce school-phase
-- boundaries, and let linked parents read published assignment resources.

ALTER TABLE learning_courses
  DROP CONSTRAINT IF EXISTS learning_courses_grade_min_check,
  DROP CONSTRAINT IF EXISTS learning_courses_grade_max_check;
ALTER TABLE learning_courses
  ADD CONSTRAINT learning_courses_grade_min_check CHECK (grade_min BETWEEN 1 AND 9),
  ADD CONSTRAINT learning_courses_grade_max_check CHECK (grade_max BETWEEN 1 AND 9);

CREATE OR REPLACE FUNCTION app_learning_parent_has_assignment(
  target_assignment UUID,
  target_user UUID,
  target_learner UUID DEFAULT NULL
)
RETURNS BOOLEAN LANGUAGE SQL SECURITY DEFINER STABLE
SET search_path = public, extensions AS $$
  SELECT EXISTS (
    SELECT 1
    FROM learning_assignment_recipients recipient
    JOIN learners learner ON learner.id = recipient.learner_id
    JOIN learner_guardians link ON link.learner_id = learner.id
    JOIN guardians guardian ON guardian.id = link.guardian_id
    JOIN learning_assignments assignment ON assignment.id = recipient.assignment_id
    WHERE recipient.assignment_id = target_assignment
      AND guardian.user_id = target_user AND target_user = app_user_id()
      AND (target_learner IS NULL OR recipient.learner_id = target_learner)
      AND assignment.status = 'published'
  );
$$;
REVOKE ALL ON FUNCTION app_learning_parent_has_assignment(UUID, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_learning_parent_has_assignment(UUID, UUID, UUID) TO mrs_app;

DROP POLICY IF EXISTS learning_courses_read ON learning_courses;
CREATE POLICY learning_courses_read ON learning_courses FOR SELECT TO mrs_app
  USING (status = 'published' OR author_id = app_user_id()
    OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'));

DROP POLICY IF EXISTS learning_courses_review_update ON learning_courses;
CREATE POLICY learning_courses_review_update ON learning_courses FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'))
  WITH CHECK (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'));

DROP POLICY IF EXISTS learning_course_lessons_read ON learning_course_lessons;
CREATE POLICY learning_course_lessons_read ON learning_course_lessons FOR SELECT TO mrs_app
  USING (EXISTS (SELECT 1 FROM learning_courses course WHERE course.id = course_id AND
    (course.status = 'published' OR course.author_id = app_user_id()
     OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'))));

DROP POLICY IF EXISTS learning_exercises_read ON learning_exercises;
CREATE POLICY learning_exercises_read ON learning_exercises FOR SELECT TO mrs_app
  USING (EXISTS (SELECT 1 FROM learning_course_lessons lesson JOIN learning_courses course ON course.id = lesson.course_id
    WHERE lesson.id = lesson_id AND (course.status = 'published' OR course.author_id = app_user_id()
      OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'))));

DROP POLICY IF EXISTS learning_exercise_keys_teacher_only ON learning_exercise_answer_keys;
CREATE POLICY learning_exercise_keys_teacher_only ON learning_exercise_answer_keys FOR ALL TO mrs_app
  USING (EXISTS (SELECT 1 FROM learning_exercises exercise JOIN learning_course_lessons lesson ON lesson.id = exercise.lesson_id
    JOIN learning_courses course ON course.id = lesson.course_id WHERE exercise.id = exercise_id
    AND (course.author_id = app_user_id() OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'))))
  WITH CHECK (EXISTS (SELECT 1 FROM learning_exercises exercise JOIN learning_course_lessons lesson ON lesson.id = exercise.lesson_id
    JOIN learning_courses course ON course.id = lesson.course_id WHERE exercise.id = exercise_id
    AND course.author_id = app_user_id() AND course.status IN ('draft', 'pending_review')));

DROP POLICY IF EXISTS learning_enrollments_read ON learning_course_enrollments;
CREATE POLICY learning_enrollments_read ON learning_course_enrollments FOR SELECT TO mrs_app
  USING (app_is_own_learner(learner_id) OR app_learning_course_author(course_id, app_user_id())
    OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'));

DROP POLICY IF EXISTS learning_certificates_read ON learning_course_certificates;
CREATE POLICY learning_certificates_read ON learning_course_certificates FOR SELECT TO mrs_app
  USING (app_is_own_learner(learner_id)
    OR app_learning_course_author(course_id, app_user_id())
    OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher')
    OR EXISTS (SELECT 1 FROM learners learner JOIN learner_guardians link ON link.learner_id = learner.id
      JOIN guardians guardian ON guardian.id = link.guardian_id
      WHERE learner.id = learning_course_certificates.learner_id AND guardian.user_id = app_user_id()));

DROP POLICY IF EXISTS learning_assignments_read ON learning_assignments;
CREATE POLICY learning_assignments_read ON learning_assignments FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR teacher_id = app_user_id()
    OR app_learning_learner_has_assignment(id, app_user_id())
    OR app_learning_parent_has_assignment(id, app_user_id()));

DROP POLICY IF EXISTS learning_questions_read ON learning_assignment_questions;
CREATE POLICY learning_questions_read ON learning_assignment_questions FOR SELECT TO mrs_app
  USING (EXISTS (SELECT 1 FROM learning_assignments assignment WHERE assignment.id = assignment_id AND (
    assignment.teacher_id = app_user_id()
    OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR app_learning_learner_has_assignment(assignment.id, app_user_id())
    OR app_learning_parent_has_assignment(assignment.id, app_user_id())
  )));

DROP POLICY IF EXISTS learning_recipients_read ON learning_assignment_recipients;
CREATE POLICY learning_recipients_read ON learning_assignment_recipients FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR app_learning_teacher_owns_assignment(assignment_id, app_user_id())
    OR EXISTS (SELECT 1 FROM learners learner WHERE learner.id = learner_id AND learner.user_id = app_user_id())
    OR app_learning_parent_has_assignment(assignment_id, app_user_id(), learner_id));

DROP POLICY IF EXISTS learning_submissions_read ON learning_submissions;
CREATE POLICY learning_submissions_read ON learning_submissions FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR EXISTS (SELECT 1 FROM learners learner WHERE learner.id = learner_id AND learner.user_id = app_user_id())
    OR EXISTS (SELECT 1 FROM learning_assignments assignment WHERE assignment.id = assignment_id AND assignment.teacher_id = app_user_id())
    OR app_learning_parent_has_assignment(assignment_id, app_user_id(), learner_id));

CREATE OR REPLACE FUNCTION app_learning_file_can_read(target_assignment UUID, target_learner UUID)
RETURNS BOOLEAN LANGUAGE SQL SECURITY DEFINER STABLE
SET search_path = public, extensions AS $$
  SELECT app_learning_teacher_owns_assignment(target_assignment, app_user_id())
    OR app_learning_learner_has_assignment(target_assignment, app_user_id())
    OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR app_learning_parent_has_assignment(target_assignment, app_user_id(), target_learner)
    OR (target_learner IS NOT NULL AND EXISTS (
      SELECT 1 FROM learners learner JOIN learner_guardians link ON link.learner_id = learner.id
      JOIN guardians guardian ON guardian.id = link.guardian_id
      WHERE learner.id = target_learner AND guardian.user_id = app_user_id()
    ));
$$;
