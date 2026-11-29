ALTER TABLE curriculum_lesson_completions
  ADD COLUMN IF NOT EXISTS delivery_status TEXT NOT NULL DEFAULT 'completed',
  ADD COLUMN IF NOT EXISTS taught_on DATE,
  ADD COLUMN IF NOT EXISTS rescheduled_to DATE,
  ADD COLUMN IF NOT EXISTS actual_work TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS reflection TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS remarks TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE curriculum_lesson_completions
  DROP CONSTRAINT IF EXISTS curriculum_lesson_completions_delivery_status_check;
ALTER TABLE curriculum_lesson_completions
  ADD CONSTRAINT curriculum_lesson_completions_delivery_status_check
  CHECK (delivery_status IN ('completed', 'partially_covered', 'not_covered', 'rescheduled'));

UPDATE curriculum_lesson_completions
SET taught_on = COALESCE(taught_on, (completed_at AT TIME ZONE 'Africa/Nairobi')::date),
    updated_at = completed_at;

GRANT UPDATE ON curriculum_lesson_completions TO mrs_app;
DROP POLICY IF EXISTS curriculum_lesson_completions_read ON curriculum_lesson_completions;
CREATE POLICY curriculum_lesson_completions_read ON curriculum_lesson_completions
  FOR SELECT TO mrs_app
  USING (
    user_id = app_user_id()
    OR app_user_role() IN ('deputy', 'senior_teacher', 'director', 'head_teacher', 'developer')
  );
DROP POLICY IF EXISTS curriculum_lesson_completions_update ON curriculum_lesson_completions;
CREATE POLICY curriculum_lesson_completions_update ON curriculum_lesson_completions
  FOR UPDATE TO mrs_app
  USING (user_id = app_user_id() AND app_user_role() IN ('teacher', 'senior_teacher'))
  WITH CHECK (user_id = app_user_id() AND app_user_role() IN ('teacher', 'senior_teacher'));

CREATE TABLE IF NOT EXISTS record_of_work_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  week_start DATE NOT NULL,
  week_end DATE NOT NULL,
  school_year INTEGER NOT NULL,
  term INTEGER NOT NULL CHECK (term BETWEEN 1 AND 3),
  teacher_name TEXT NOT NULL,
  class_name TEXT NOT NULL,
  subject_name TEXT NOT NULL,
  entries JSONB NOT NULL DEFAULT '[]'::jsonb,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (teacher_id, class_id, subject_id, week_start, school_year, term)
);

CREATE INDEX IF NOT EXISTS idx_record_of_work_submissions_week
  ON record_of_work_submissions (week_start DESC, class_id, subject_id);

ALTER TABLE record_of_work_submissions ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON record_of_work_submissions TO mrs_app;
DROP POLICY IF EXISTS record_of_work_submissions_read ON record_of_work_submissions;
CREATE POLICY record_of_work_submissions_read ON record_of_work_submissions
  FOR SELECT TO mrs_app
  USING (app_user_role() IN ('deputy', 'senior_teacher', 'director', 'head_teacher', 'developer'));
