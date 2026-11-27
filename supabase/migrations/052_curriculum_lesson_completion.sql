CREATE TABLE IF NOT EXISTS curriculum_lesson_completions (
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  scheme_id UUID NOT NULL,
  lesson_id TEXT NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, scheme_id, lesson_id),
  FOREIGN KEY (scheme_id, lesson_id)
    REFERENCES curriculum_lessons(scheme_id, lesson_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_curriculum_lesson_completions_scheme_week_lookup
  ON curriculum_lesson_completions (scheme_id, lesson_id);

ALTER TABLE curriculum_lesson_completions ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON curriculum_lesson_completions TO mrs_app;

DROP POLICY IF EXISTS curriculum_lesson_completions_read ON curriculum_lesson_completions;
CREATE POLICY curriculum_lesson_completions_read ON curriculum_lesson_completions
  FOR SELECT TO mrs_app
  USING (user_id = app_user_id());

DROP POLICY IF EXISTS curriculum_lesson_completions_insert ON curriculum_lesson_completions;
CREATE POLICY curriculum_lesson_completions_insert ON curriculum_lesson_completions
  FOR INSERT TO mrs_app
  WITH CHECK (
    user_id = app_user_id()
    AND app_user_role() IN ('teacher', 'senior_teacher')
  );
