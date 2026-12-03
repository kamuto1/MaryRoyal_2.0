-- Free, curriculum-linked independent learning, practice activity, and certificates.
CREATE TABLE IF NOT EXISTS learning_courses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id UUID NOT NULL REFERENCES profiles(id),
  title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 180),
  description TEXT NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 5000),
  category TEXT NOT NULL CHECK (length(btrim(category)) BETWEEN 1 AND 80),
  subject_id UUID REFERENCES subjects(id),
  curriculum_item_id UUID REFERENCES curriculum_items(id),
  grade_min INTEGER NOT NULL DEFAULT 3 CHECK (grade_min BETWEEN 3 AND 9),
  grade_max INTEGER NOT NULL DEFAULT 9 CHECK (grade_max BETWEEN 3 AND 9),
  difficulty TEXT NOT NULL DEFAULT 'beginner' CHECK (difficulty IN ('beginner', 'intermediate', 'advanced')),
  duration_minutes INTEGER NOT NULL DEFAULT 60 CHECK (duration_minutes BETWEEN 5 AND 100000),
  course_kind TEXT NOT NULL DEFAULT 'enrichment' CHECK (course_kind IN ('enrichment', 'curriculum_support')),
  certificate_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  certificate_min_percent NUMERIC(5,2) NOT NULL DEFAULT 60 CHECK (certificate_min_percent BETWEEN 0 AND 100),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_review', 'published', 'archived')),
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (grade_min <= grade_max)
);
CREATE INDEX IF NOT EXISTS idx_learning_courses_library ON learning_courses(status, category, grade_min, grade_max);
CREATE INDEX IF NOT EXISTS idx_learning_courses_subject ON learning_courses(subject_id, status);

CREATE TABLE IF NOT EXISTS learning_course_lessons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id UUID NOT NULL REFERENCES learning_courses(id) ON DELETE CASCADE,
  curriculum_item_id UUID REFERENCES curriculum_items(id),
  title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 180),
  content TEXT NOT NULL DEFAULT '' CHECK (length(content) <= 20000),
  youtube_video_id TEXT CHECK (youtube_video_id IS NULL OR youtube_video_id ~ '^[A-Za-z0-9_-]{11}$'),
  youtube_reviewed_by UUID REFERENCES profiles(id),
  youtube_reviewed_at TIMESTAMPTZ,
  estimated_minutes INTEGER NOT NULL DEFAULT 15 CHECK (estimated_minutes BETWEEN 1 AND 10000),
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 100),
  required BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (course_id, position)
);
CREATE INDEX IF NOT EXISTS idx_learning_course_lessons_course ON learning_course_lessons(course_id, position);

CREATE TABLE IF NOT EXISTS learning_exercises (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id UUID NOT NULL REFERENCES learning_course_lessons(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 100),
  prompt TEXT NOT NULL CHECK (length(btrim(prompt)) BETWEEN 1 AND 4000),
  question_type TEXT NOT NULL CHECK (question_type IN ('multiple_choice', 'true_false', 'fill_blank', 'short_answer')),
  options JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(options) = 'array'),
  marks NUMERIC(7,2) NOT NULL DEFAULT 1 CHECK (marks > 0 AND marks <= 100000),
  UNIQUE (lesson_id, position)
);

CREATE TABLE IF NOT EXISTS learning_exercise_answer_keys (
  exercise_id UUID PRIMARY KEY REFERENCES learning_exercises(id) ON DELETE CASCADE,
  accepted_answers JSONB NOT NULL CHECK (jsonb_typeof(accepted_answers) = 'array'),
  explanation TEXT NOT NULL DEFAULT '' CHECK (length(explanation) <= 4000)
);

CREATE TABLE IF NOT EXISTS learning_course_enrollments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id UUID NOT NULL REFERENCES learning_courses(id) ON DELETE CASCADE,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_accessed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'withdrawn')),
  UNIQUE (course_id, learner_id)
);
CREATE INDEX IF NOT EXISTS idx_learning_enrollments_learner ON learning_course_enrollments(learner_id, status, enrolled_at DESC);

CREATE TABLE IF NOT EXISTS learning_lesson_progress (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id UUID NOT NULL REFERENCES learning_course_enrollments(id) ON DELETE CASCADE,
  lesson_id UUID NOT NULL REFERENCES learning_course_lessons(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  last_position_seconds INTEGER NOT NULL DEFAULT 0 CHECK (last_position_seconds >= 0),
  UNIQUE (enrollment_id, lesson_id)
);

CREATE TABLE IF NOT EXISTS learning_exercise_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  lesson_id UUID NOT NULL REFERENCES learning_course_lessons(id) ON DELETE CASCADE,
  answers JSONB NOT NULL CHECK (jsonb_typeof(answers) = 'object'),
  score NUMERIC(7,2) NOT NULL CHECK (score >= 0),
  max_marks NUMERIC(7,2) NOT NULL CHECK (max_marks > 0),
  percentage NUMERIC(5,2) NOT NULL CHECK (percentage BETWEEN 0 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_learning_exercise_attempts_learner ON learning_exercise_attempts(learner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS learning_activity_days (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  activity_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'Africa/Nairobi')::date,
  activity_type TEXT NOT NULL CHECK (activity_type IN ('course_enrollment', 'lesson_started', 'lesson_completed', 'practice', 'assignment')),
  course_id UUID REFERENCES learning_courses(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (learner_id, activity_date, activity_type, course_id)
);
CREATE INDEX IF NOT EXISTS idx_learning_activity_days_streak ON learning_activity_days(learner_id, activity_date DESC);

CREATE TABLE IF NOT EXISTS learning_course_certificates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id UUID NOT NULL UNIQUE REFERENCES learning_course_enrollments(id) ON DELETE CASCADE,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  course_id UUID NOT NULL REFERENCES learning_courses(id),
  certificate_code TEXT NOT NULL UNIQUE,
  awarded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app_learning_course_author(target_course UUID, target_user UUID)
RETURNS BOOLEAN LANGUAGE SQL SECURITY DEFINER STABLE
SET search_path = public, extensions AS $$
  SELECT EXISTS (SELECT 1 FROM learning_courses WHERE id = target_course AND author_id = target_user);
$$;
CREATE OR REPLACE FUNCTION app_learning_course_learner(target_course UUID, target_user UUID)
RETURNS BOOLEAN LANGUAGE SQL SECURITY DEFINER STABLE
SET search_path = public, extensions AS $$
  SELECT EXISTS (
    SELECT 1 FROM learning_course_enrollments enrollment
    JOIN learners learner ON learner.id = enrollment.learner_id
    WHERE enrollment.course_id = target_course AND enrollment.status = 'active' AND learner.user_id = target_user
  );
$$;
REVOKE ALL ON FUNCTION app_learning_course_author(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_learning_course_learner(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_learning_course_author(UUID, UUID) TO mrs_app;
GRANT EXECUTE ON FUNCTION app_learning_course_learner(UUID, UUID) TO mrs_app;

ALTER TABLE learning_courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_course_lessons ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_exercises ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_exercise_answer_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_course_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_lesson_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_exercise_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_activity_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_course_certificates ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON learning_courses TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON learning_course_lessons, learning_exercises, learning_exercise_answer_keys TO mrs_app;
GRANT SELECT, INSERT, UPDATE ON learning_course_enrollments, learning_lesson_progress TO mrs_app;
GRANT SELECT, INSERT ON learning_exercise_attempts, learning_activity_days, learning_course_certificates TO mrs_app;

DROP POLICY IF EXISTS learning_courses_read ON learning_courses;
CREATE POLICY learning_courses_read ON learning_courses FOR SELECT TO mrs_app
  USING (status = 'published' OR author_id = app_user_id() OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy'));
DROP POLICY IF EXISTS learning_courses_author_write ON learning_courses;
CREATE POLICY learning_courses_author_write ON learning_courses FOR INSERT TO mrs_app
  WITH CHECK (author_id = app_user_id() AND app_user_role() IN ('teacher', 'senior_teacher', 'head_teacher', 'deputy', 'director', 'developer'));
CREATE POLICY learning_courses_author_update ON learning_courses FOR UPDATE TO mrs_app
  USING (author_id = app_user_id() AND status IN ('draft', 'pending_review'))
  WITH CHECK (author_id = app_user_id() AND status IN ('draft', 'pending_review'));
CREATE POLICY learning_courses_review_update ON learning_courses FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy'))
  WITH CHECK (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy'));

DROP POLICY IF EXISTS learning_course_lessons_read ON learning_course_lessons;
CREATE POLICY learning_course_lessons_read ON learning_course_lessons FOR SELECT TO mrs_app
  USING (EXISTS (SELECT 1 FROM learning_courses course WHERE course.id = course_id AND
    (course.status = 'published' OR course.author_id = app_user_id() OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy'))));
CREATE POLICY learning_course_lessons_write ON learning_course_lessons FOR ALL TO mrs_app
  USING (EXISTS (SELECT 1 FROM learning_courses course WHERE course.id = course_id AND course.author_id = app_user_id() AND course.status IN ('draft', 'pending_review')))
  WITH CHECK (EXISTS (SELECT 1 FROM learning_courses course WHERE course.id = course_id AND course.author_id = app_user_id() AND course.status IN ('draft', 'pending_review')));

DROP POLICY IF EXISTS learning_exercises_read ON learning_exercises;
CREATE POLICY learning_exercises_read ON learning_exercises FOR SELECT TO mrs_app
  USING (EXISTS (SELECT 1 FROM learning_course_lessons lesson JOIN learning_courses course ON course.id = lesson.course_id
    WHERE lesson.id = lesson_id AND (course.status = 'published' OR course.author_id = app_user_id() OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy'))));
CREATE POLICY learning_exercises_write ON learning_exercises FOR ALL TO mrs_app
  USING (EXISTS (SELECT 1 FROM learning_course_lessons lesson JOIN learning_courses course ON course.id = lesson.course_id
    WHERE lesson.id = lesson_id AND course.author_id = app_user_id() AND course.status IN ('draft', 'pending_review')))
  WITH CHECK (EXISTS (SELECT 1 FROM learning_course_lessons lesson JOIN learning_courses course ON course.id = lesson.course_id
    WHERE lesson.id = lesson_id AND course.author_id = app_user_id() AND course.status IN ('draft', 'pending_review')));
CREATE POLICY learning_exercise_keys_teacher_only ON learning_exercise_answer_keys FOR ALL TO mrs_app
  USING (EXISTS (SELECT 1 FROM learning_exercises exercise JOIN learning_course_lessons lesson ON lesson.id = exercise.lesson_id
    JOIN learning_courses course ON course.id = lesson.course_id WHERE exercise.id = exercise_id
    AND (course.author_id = app_user_id() OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy'))))
  WITH CHECK (EXISTS (SELECT 1 FROM learning_exercises exercise JOIN learning_course_lessons lesson ON lesson.id = exercise.lesson_id
    JOIN learning_courses course ON course.id = lesson.course_id WHERE exercise.id = exercise_id
    AND course.author_id = app_user_id() AND course.status IN ('draft', 'pending_review')));

DROP POLICY IF EXISTS learning_enrollments_read ON learning_course_enrollments;
CREATE POLICY learning_enrollments_read ON learning_course_enrollments FOR SELECT TO mrs_app
  USING (app_is_own_learner(learner_id) OR app_learning_course_author(course_id, app_user_id()) OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy'));
CREATE POLICY learning_enrollments_insert ON learning_course_enrollments FOR INSERT TO mrs_app
  WITH CHECK (app_is_own_learner(learner_id) AND EXISTS (SELECT 1 FROM learning_courses WHERE id = course_id AND status = 'published'));
CREATE POLICY learning_enrollments_update ON learning_course_enrollments FOR UPDATE TO mrs_app
  USING (app_is_own_learner(learner_id)) WITH CHECK (app_is_own_learner(learner_id));

DROP POLICY IF EXISTS learning_lesson_progress_read ON learning_lesson_progress;
CREATE POLICY learning_lesson_progress_read ON learning_lesson_progress FOR SELECT TO mrs_app
  USING (EXISTS (SELECT 1 FROM learning_course_enrollments enrollment WHERE enrollment.id = enrollment_id AND
    (app_is_own_learner(enrollment.learner_id) OR app_learning_course_author(enrollment.course_id, app_user_id()))));
CREATE POLICY learning_lesson_progress_write ON learning_lesson_progress FOR ALL TO mrs_app
  USING (EXISTS (SELECT 1 FROM learning_course_enrollments enrollment WHERE enrollment.id = enrollment_id AND app_is_own_learner(enrollment.learner_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM learning_course_enrollments enrollment WHERE enrollment.id = enrollment_id AND app_is_own_learner(enrollment.learner_id)));

DROP POLICY IF EXISTS learning_exercise_attempts_read ON learning_exercise_attempts;
CREATE POLICY learning_exercise_attempts_read ON learning_exercise_attempts FOR SELECT TO mrs_app
  USING (app_is_own_learner(learner_id)
    OR EXISTS (SELECT 1 FROM learners learner JOIN learner_guardians link ON link.learner_id = learner.id JOIN guardians guardian ON guardian.id = link.guardian_id
      WHERE learner.id = learning_exercise_attempts.learner_id AND guardian.user_id = app_user_id())
    OR EXISTS (SELECT 1 FROM learning_course_lessons lesson JOIN learning_courses course ON course.id = lesson.course_id
      WHERE lesson.id = learning_exercise_attempts.lesson_id AND app_learning_course_author(course.id, app_user_id())));
CREATE POLICY learning_exercise_attempts_insert ON learning_exercise_attempts FOR INSERT TO mrs_app
  WITH CHECK (app_is_own_learner(learner_id) AND app_learning_course_learner((SELECT course_id FROM learning_course_lessons WHERE id = lesson_id), app_user_id()));

DROP POLICY IF EXISTS learning_activity_days_read ON learning_activity_days;
CREATE POLICY learning_activity_days_read ON learning_activity_days FOR SELECT TO mrs_app USING (app_is_own_learner(learner_id));
CREATE POLICY learning_activity_days_insert ON learning_activity_days FOR INSERT TO mrs_app WITH CHECK (app_is_own_learner(learner_id));

DROP POLICY IF EXISTS learning_certificates_read ON learning_course_certificates;
CREATE POLICY learning_certificates_read ON learning_course_certificates FOR SELECT TO mrs_app
  USING (app_is_own_learner(learner_id)
    OR app_learning_course_author(course_id, app_user_id())
    OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR EXISTS (SELECT 1 FROM learners learner JOIN learner_guardians link ON link.learner_id = learner.id JOIN guardians guardian ON guardian.id = link.guardian_id
      WHERE learner.id = learning_course_certificates.learner_id AND guardian.user_id = app_user_id()));
CREATE POLICY learning_certificates_award ON learning_course_certificates FOR INSERT TO mrs_app
  WITH CHECK (app_is_own_learner(learner_id) AND EXISTS (SELECT 1 FROM learning_course_enrollments enrollment
    WHERE enrollment.id = enrollment_id AND enrollment.learner_id = learner_id AND enrollment.course_id = course_id AND enrollment.status = 'completed'));
