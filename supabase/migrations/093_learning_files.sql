-- Private learning files are metadata-scoped to an assignment or submission.
-- The backing object store remains private; downloads go through an authorized
-- application route and never expose service credentials or public URLs.
CREATE TABLE IF NOT EXISTS learning_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id UUID NOT NULL REFERENCES learning_assignments(id) ON DELETE CASCADE,
  submission_id UUID REFERENCES learning_submissions(id) ON DELETE CASCADE,
  learner_id UUID REFERENCES learners(id) ON DELETE CASCADE,
  uploaded_by UUID NOT NULL REFERENCES profiles(id),
  submission_version INTEGER CHECK (submission_version IS NULL OR submission_version > 0),
  file_role TEXT NOT NULL CHECK (file_role IN ('assignment_resource', 'learner_submission')),
  storage_path TEXT NOT NULL UNIQUE CHECK (storage_path LIKE 'uploads/learning/%'),
  file_name TEXT NOT NULL CHECK (length(file_name) BETWEEN 1 AND 180),
  content_type TEXT NOT NULL CHECK (content_type IN (
    'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'image/jpeg', 'image/png', 'image/webp'
  )),
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 8388608),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (file_role = 'assignment_resource' AND submission_id IS NULL AND learner_id IS NULL AND submission_version IS NULL)
    OR
    (file_role = 'learner_submission' AND submission_id IS NOT NULL AND learner_id IS NOT NULL AND submission_version IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_learning_files_assignment ON learning_files(assignment_id, file_role, created_at);
CREATE INDEX IF NOT EXISTS idx_learning_files_submission ON learning_files(submission_id, submission_version, created_at);

ALTER TABLE learning_files ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON learning_files TO mrs_app;

CREATE OR REPLACE FUNCTION app_learning_file_can_read(target_assignment UUID, target_learner UUID)
RETURNS BOOLEAN LANGUAGE SQL SECURITY DEFINER STABLE
SET search_path = public, extensions AS $$
  SELECT app_learning_teacher_owns_assignment(target_assignment, app_user_id())
    OR app_learning_learner_has_assignment(target_assignment, app_user_id())
    OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy')
    OR (target_learner IS NOT NULL AND EXISTS (
      SELECT 1 FROM learners learner JOIN learner_guardians link ON link.learner_id = learner.id
      JOIN guardians guardian ON guardian.id = link.guardian_id
      WHERE learner.id = target_learner AND guardian.user_id = app_user_id()
    ));
$$;
REVOKE ALL ON FUNCTION app_learning_file_can_read(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_learning_file_can_read(UUID, UUID) TO mrs_app;

DROP POLICY IF EXISTS learning_files_read ON learning_files;
CREATE POLICY learning_files_read ON learning_files FOR SELECT TO mrs_app
  USING (app_learning_file_can_read(assignment_id, learner_id));

DROP POLICY IF EXISTS learning_files_teacher_insert ON learning_files;
CREATE POLICY learning_files_teacher_insert ON learning_files FOR INSERT TO mrs_app
  WITH CHECK (
    file_role = 'assignment_resource' AND uploaded_by = app_user_id()
    AND app_learning_teacher_owns_assignment(assignment_id, app_user_id())
  );

DROP POLICY IF EXISTS learning_files_learner_insert ON learning_files;
CREATE POLICY learning_files_learner_insert ON learning_files FOR INSERT TO mrs_app
  WITH CHECK (
    file_role = 'learner_submission' AND uploaded_by = app_user_id()
    AND learner_id IS NOT NULL AND app_is_own_learner(learner_id)
    AND app_learning_learner_has_assignment(assignment_id, app_user_id())
    AND EXISTS (
      SELECT 1 FROM learning_submissions submission
      WHERE submission.id = submission_id AND submission.assignment_id = assignment_id
        AND submission.learner_id = learner_id
    )
  );
