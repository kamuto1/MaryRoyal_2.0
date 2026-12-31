ALTER TABLE mpesa_stk_requests
  ALTER COLUMN parent_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS initiated_by UUID REFERENCES profiles(id),
  ADD COLUMN IF NOT EXISTS fee_section TEXT NOT NULL DEFAULT 'tuition';

CREATE UNIQUE INDEX IF NOT EXISTS idx_mpesa_stk_requests_one_staff_active
  ON mpesa_stk_requests (initiated_by, learner_id)
  WHERE initiated_by IS NOT NULL AND status IN ('initiating', 'pending', 'review');

DROP POLICY IF EXISTS mpesa_stk_requests_insert ON mpesa_stk_requests;
CREATE POLICY mpesa_stk_requests_insert ON mpesa_stk_requests
  FOR INSERT TO mrs_app
  WITH CHECK (
    (
      app_user_role() = 'parent'
      AND parent_id = app_user_id()
      AND initiated_by IS NULL
      AND app_is_parent_of_learner(learner_id)
    )
    OR
    (
      app_user_role() IN ('developer', 'director', 'head_teacher', 'accountant', 'secretary')
      AND parent_id IS NULL
      AND initiated_by = app_user_id()
      AND EXISTS (SELECT 1 FROM learners WHERE id = learner_id AND status = 'active')
    )
  );

DROP POLICY IF EXISTS mpesa_stk_requests_parent_update ON mpesa_stk_requests;
CREATE POLICY mpesa_stk_requests_parent_update ON mpesa_stk_requests
  FOR UPDATE TO mrs_app
  USING (
    (app_user_role() = 'parent' AND parent_id = app_user_id())
    OR (app_user_role() IN ('developer', 'director', 'head_teacher', 'accountant', 'secretary') AND initiated_by = app_user_id())
  )
  WITH CHECK (
    (app_user_role() = 'parent' AND parent_id = app_user_id())
    OR (app_user_role() IN ('developer', 'director', 'head_teacher', 'accountant', 'secretary') AND initiated_by = app_user_id())
  );
