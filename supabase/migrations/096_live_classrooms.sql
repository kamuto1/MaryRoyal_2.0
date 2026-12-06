CREATE TABLE IF NOT EXISTS live_classrooms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_name TEXT NOT NULL UNIQUE CHECK (length(room_name) BETWEEN 8 AND 64),
  title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 180),
  class_id UUID NOT NULL REFERENCES classes(id) ON DELETE RESTRICT,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
  teacher_id UUID NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  teacher_name TEXT NOT NULL CHECK (length(btrim(teacher_name)) BETWEEN 1 AND 160),
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'ended')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((status = 'live' AND ended_at IS NULL) OR (status = 'ended' AND ended_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_live_classrooms_class_status
  ON live_classrooms (class_id, status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_live_classrooms_teacher_status
  ON live_classrooms (teacher_id, status, started_at DESC);

ALTER TABLE live_classrooms ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON live_classrooms TO mrs_app;

CREATE POLICY live_classrooms_read ON live_classrooms
  FOR SELECT TO mrs_app
  USING (
    teacher_id = app_user_id()
    OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR EXISTS (
      SELECT 1
      FROM learners learner
      WHERE learner.user_id = app_user_id()
        AND learner.class_id = live_classrooms.class_id
        AND learner.status = 'active'
    )
    OR EXISTS (
      SELECT 1
      FROM class_subjects assignment
      JOIN classes class ON class.id = assignment.class_id
      WHERE assignment.class_id = live_classrooms.class_id
        AND assignment.subject_id = live_classrooms.subject_id
        AND (assignment.teacher_id = app_user_id() OR class.class_teacher_id = app_user_id())
    )
  );

CREATE POLICY live_classrooms_create ON live_classrooms
  FOR INSERT TO mrs_app
  WITH CHECK (
    teacher_id = app_user_id()
    AND EXISTS (
      SELECT 1
      FROM class_subjects assignment
      JOIN classes class ON class.id = assignment.class_id
      WHERE assignment.class_id = live_classrooms.class_id
        AND assignment.subject_id = live_classrooms.subject_id
        AND (
          app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
          OR (
            app_user_role() IN ('teacher', 'senior_teacher')
            AND (assignment.teacher_id = app_user_id() OR class.class_teacher_id = app_user_id())
          )
        )
    )
  );

CREATE POLICY live_classrooms_end ON live_classrooms
  FOR UPDATE TO mrs_app
  USING (
    status = 'live'
    AND (teacher_id = app_user_id() OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy'))
  )
  WITH CHECK (
    status IN ('live', 'ended')
    AND (teacher_id = app_user_id() OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy'))
  );
