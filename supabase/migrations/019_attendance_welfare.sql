-- ============================================================
-- 019_attendance_welfare.sql
-- Attendance amendment audit trail + welfare auto-enrolment marker.
-- Also widens welfare ledger read policies so a member can see their
-- own loans, repayments and approval decisions on the member dashboard.
-- ============================================================

-- ----------------------------------------------------------------
-- Attendance amendment audit table
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendance_amendments (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  register_id   UUID NOT NULL REFERENCES attendance_registers(id) ON DELETE CASCADE,
  class_id      UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  register_date DATE NOT NULL,
  actor_id      UUID NOT NULL REFERENCES profiles(id),
  actor_name    TEXT NOT NULL,
  action        TEXT NOT NULL CHECK (action IN ('submit','teacher_edit','manager_amend','confirm')),
  reason        TEXT,
  old_status    TEXT,
  new_status    TEXT,
  old_data      JSONB,
  new_data      JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_attendance_amendments_register
  ON attendance_amendments(register_id, created_at);
CREATE INDEX IF NOT EXISTS idx_attendance_amendments_actor
  ON attendance_amendments(actor_id, created_at);

ALTER TABLE attendance_amendments ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT ON attendance_amendments TO mrs_app;

DROP POLICY IF EXISTS attendance_amendments_select ON attendance_amendments;
CREATE POLICY attendance_amendments_select ON attendance_amendments FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('deputy','head_teacher','director')
    OR actor_id = app_user_id()
  );

DROP POLICY IF EXISTS attendance_amendments_insert ON attendance_amendments;
CREATE POLICY attendance_amendments_insert ON attendance_amendments FOR INSERT TO mrs_app
  WITH CHECK (actor_id = app_user_id());

-- ----------------------------------------------------------------
-- Welfare auto-enrolment marker
-- Set to TRUE by /staff/create for teacher and senior_teacher accounts.
-- ----------------------------------------------------------------
ALTER TABLE welfare_members
  ADD COLUMN IF NOT EXISTS auto_enrolled BOOLEAN NOT NULL DEFAULT FALSE;

-- ----------------------------------------------------------------
-- Welfare self-service read policies
-- A member must be able to read their own loans, repayments and approvals
-- from the single /welfare/member dashboard. Existing manager rules stay.
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS welfare_loans_select ON welfare_loans;
CREATE POLICY welfare_loans_select ON welfare_loans FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('director','head_teacher','accountant')
    OR app_is_welfare_chair()
    OR app_has_privilege('record_welfare')
    OR EXISTS (
      SELECT 1 FROM welfare_applications wa
      JOIN welfare_members wm ON wm.id = wa.member_id
      WHERE wa.id = welfare_loans.application_id AND wm.user_id = app_user_id()
    )
  );

-- SECURITY DEFINER helper avoids recursive RLS on welfare_repayments.
CREATE OR REPLACE FUNCTION app_can_read_welfare_repayment(p_repayment_id UUID) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM welfare_repayments wr
    JOIN welfare_loans wl ON wl.id = wr.loan_id
    JOIN welfare_applications wa ON wa.id = wl.application_id
    JOIN welfare_members wm ON wm.id = wa.member_id
    WHERE wr.id = p_repayment_id AND wm.user_id = app_user_id()
  )
$$;

GRANT EXECUTE ON FUNCTION app_can_read_welfare_repayment(UUID) TO mrs_app;

DROP POLICY IF EXISTS welfare_repayments_select ON welfare_repayments;
CREATE POLICY welfare_repayments_select ON welfare_repayments FOR SELECT TO mrs_app
  USING (
    app_user_role() = 'director'
    OR app_has_privilege('record_welfare')
    OR app_can_read_welfare_repayment(id)
  );

DROP POLICY IF EXISTS welfare_approvals_select ON welfare_approvals;
CREATE POLICY welfare_approvals_select ON welfare_approvals FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('director','head_teacher')
    OR app_is_welfare_chair()
    OR EXISTS (
      SELECT 1 FROM welfare_applications wa
      JOIN welfare_members wm ON wm.id = wa.member_id
      WHERE wa.id = welfare_approvals.application_id AND wm.user_id = app_user_id()
    )
  );
