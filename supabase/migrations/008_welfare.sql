-- ============================================================
-- 008_welfare.sql  — Staff Welfare Savings Scheme
-- ============================================================

-- ----------------------------------------------------------------
-- user_privileges: dynamic, ad-hoc permission grants
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_privileges (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  privilege   TEXT NOT NULL,
  granted_by  UUID REFERENCES profiles(id),
  granted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at  TIMESTAMPTZ,
  revoked_by  UUID REFERENCES profiles(id)
);

-- Only one active grant per (user, privilege)
CREATE UNIQUE INDEX IF NOT EXISTS user_privileges_active_uniq
  ON user_privileges (user_id, privilege)
  WHERE revoked_at IS NULL;

-- ----------------------------------------------------------------
-- welfare_members
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS welfare_members (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  enrolled_by UUID NOT NULL REFERENCES profiles(id),
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  active      BOOLEAN NOT NULL DEFAULT TRUE
);

-- ----------------------------------------------------------------
-- welfare_contributions
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS welfare_contributions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id   UUID NOT NULL REFERENCES welfare_members(id) ON DELETE CASCADE,
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  month       DATE NOT NULL,         -- stored as first day of month
  recorded_by UUID REFERENCES profiles(id),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  receipt_no  TEXT NOT NULL UNIQUE,
  UNIQUE (member_id, month)
);

-- ----------------------------------------------------------------
-- welfare_applications
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS welfare_applications (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id      UUID NOT NULL REFERENCES welfare_members(id) ON DELETE CASCADE,
  type           TEXT NOT NULL CHECK (type IN ('advance','loan')),
  amount         NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  purpose        TEXT,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','paid_out')),
  applied_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decline_reason TEXT,
  paid_out_at    TIMESTAMPTZ,
  paid_out_by    UUID REFERENCES profiles(id)
);

-- ----------------------------------------------------------------
-- welfare_approvals
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS welfare_approvals (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id UUID NOT NULL REFERENCES welfare_applications(id) ON DELETE CASCADE,
  approved_by    UUID NOT NULL REFERENCES profiles(id),
  capacity       TEXT NOT NULL CHECK (capacity IN ('chair','director')),
  decision       TEXT NOT NULL CHECK (decision IN ('approve','decline')),
  reason         TEXT,
  decided_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (application_id, capacity)
);

-- ----------------------------------------------------------------
-- welfare_loans
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS welfare_loans (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id     UUID NOT NULL UNIQUE REFERENCES welfare_applications(id) ON DELETE CASCADE,
  principal          NUMERIC(12,2) NOT NULL,
  interest_rate      NUMERIC(5,4) NOT NULL,
  term_months        INT NOT NULL DEFAULT 12,
  monthly_instalment NUMERIC(12,2) NOT NULL,
  disbursed_at       TIMESTAMPTZ,
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','settled','defaulted'))
);

-- ----------------------------------------------------------------
-- welfare_repayments
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS welfare_repayments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id     UUID NOT NULL REFERENCES welfare_loans(id) ON DELETE CASCADE,
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  paid_at     DATE NOT NULL,
  recorded_by UUID REFERENCES profiles(id),
  receipt_no  TEXT NOT NULL UNIQUE
);

-- ----------------------------------------------------------------
-- welfare_settings
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS welfare_settings (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key        TEXT NOT NULL UNIQUE,
  value      TEXT,
  updated_by UUID REFERENCES profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed default settings (idempotent)
INSERT INTO welfare_settings (key, value, updated_by, updated_at) VALUES
  ('max_advance_kes',           '3000', NULL, NOW()),
  ('max_advance_outstanding',   '1',    NULL, NOW()),
  ('loan_interest_rate',        NULL,   NULL, NOW()),
  ('loan_term_months',          '12',   NULL, NOW()),
  ('loan_max_pct_contributions','60',   NULL, NOW())
ON CONFLICT (key) DO NOTHING;

-- ================================================================
-- RLS
-- ================================================================

ALTER TABLE user_privileges     ENABLE ROW LEVEL SECURITY;
ALTER TABLE welfare_members     ENABLE ROW LEVEL SECURITY;
ALTER TABLE welfare_contributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE welfare_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE welfare_approvals   ENABLE ROW LEVEL SECURITY;
ALTER TABLE welfare_loans       ENABLE ROW LEVEL SECURITY;
ALTER TABLE welfare_repayments  ENABLE ROW LEVEL SECURITY;
ALTER TABLE welfare_settings    ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON user_privileges      TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON welfare_members      TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON welfare_contributions TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON welfare_applications  TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON welfare_approvals    TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON welfare_loans        TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON welfare_repayments   TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON welfare_settings     TO mrs_app;

-- Helper: check if current user has a named privilege (active, not revoked)
CREATE OR REPLACE FUNCTION app_has_privilege(priv TEXT) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_privileges
    WHERE user_id = app_user_id()
      AND privilege = priv
      AND revoked_at IS NULL
  )
$$;

-- Helper: check if current user is a welfare chair (holds the welfare_chair privilege)
CREATE OR REPLACE FUNCTION app_is_welfare_chair() RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT app_has_privilege('welfare_chair')
$$;

-- Helper: check if current user is an active welfare member
CREATE OR REPLACE FUNCTION app_is_welfare_member() RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM welfare_members
    WHERE user_id = app_user_id() AND active = TRUE
  )
$$;

-- ----------------------------------------------------------------
-- user_privileges policies
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS user_privileges_select ON user_privileges;
CREATE POLICY user_privileges_select ON user_privileges FOR SELECT TO mrs_app
  USING (app_user_role() = 'director' OR user_id = app_user_id());

DROP POLICY IF EXISTS user_privileges_insert ON user_privileges;
CREATE POLICY user_privileges_insert ON user_privileges FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() = 'director');

DROP POLICY IF EXISTS user_privileges_delete ON user_privileges;
CREATE POLICY user_privileges_delete ON user_privileges FOR DELETE TO mrs_app
  USING (app_user_role() = 'director');

DROP POLICY IF EXISTS user_privileges_update ON user_privileges;
CREATE POLICY user_privileges_update ON user_privileges FOR UPDATE TO mrs_app
  USING (app_user_role() = 'director');

-- ----------------------------------------------------------------
-- welfare_members policies
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS welfare_members_select ON welfare_members;
CREATE POLICY welfare_members_select ON welfare_members FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('director','head_teacher','accountant')
    OR app_is_welfare_chair()
    OR app_has_privilege('record_welfare')
    OR user_id = app_user_id()
  );

DROP POLICY IF EXISTS welfare_members_insert ON welfare_members;
CREATE POLICY welfare_members_insert ON welfare_members FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() = 'director');

DROP POLICY IF EXISTS welfare_members_update ON welfare_members;
CREATE POLICY welfare_members_update ON welfare_members FOR UPDATE TO mrs_app
  USING (app_user_role() = 'director');

-- ----------------------------------------------------------------
-- welfare_contributions policies
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS welfare_contributions_select ON welfare_contributions;
CREATE POLICY welfare_contributions_select ON welfare_contributions FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('director','accountant')
    OR app_has_privilege('record_welfare')
    OR EXISTS (
      SELECT 1 FROM welfare_members wm
      WHERE wm.id = welfare_contributions.member_id
        AND wm.user_id = app_user_id()
    )
  );

DROP POLICY IF EXISTS welfare_contributions_insert ON welfare_contributions;
CREATE POLICY welfare_contributions_insert ON welfare_contributions FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() = 'director'
    OR app_has_privilege('record_welfare')
  );

-- ----------------------------------------------------------------
-- welfare_applications policies
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS welfare_applications_select ON welfare_applications;
CREATE POLICY welfare_applications_select ON welfare_applications FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('director','head_teacher')
    OR app_is_welfare_chair()
    OR EXISTS (
      SELECT 1 FROM welfare_members wm
      WHERE wm.id = welfare_applications.member_id
        AND wm.user_id = app_user_id()
    )
  );

DROP POLICY IF EXISTS welfare_applications_insert ON welfare_applications;
CREATE POLICY welfare_applications_insert ON welfare_applications FOR INSERT TO mrs_app
  WITH CHECK (app_is_welfare_member());

DROP POLICY IF EXISTS welfare_applications_update ON welfare_applications;
CREATE POLICY welfare_applications_update ON welfare_applications FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('director','head_teacher')
    OR app_is_welfare_chair()
  );

-- ----------------------------------------------------------------
-- welfare_approvals policies
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS welfare_approvals_select ON welfare_approvals;
CREATE POLICY welfare_approvals_select ON welfare_approvals FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('director','head_teacher')
    OR app_is_welfare_chair()
  );

DROP POLICY IF EXISTS welfare_approvals_insert ON welfare_approvals;
CREATE POLICY welfare_approvals_insert ON welfare_approvals FOR INSERT TO mrs_app
  WITH CHECK (
    (capacity = 'chair'    AND app_is_welfare_chair())
    OR (capacity = 'director' AND app_user_role() = 'director')
  );

-- ----------------------------------------------------------------
-- welfare_loans policies
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS welfare_loans_select ON welfare_loans;
CREATE POLICY welfare_loans_select ON welfare_loans FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('director','head_teacher','accountant')
    OR app_is_welfare_chair()
    OR app_has_privilege('record_welfare')
  );

DROP POLICY IF EXISTS welfare_loans_insert ON welfare_loans;
CREATE POLICY welfare_loans_insert ON welfare_loans FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() = 'director');

DROP POLICY IF EXISTS welfare_loans_update ON welfare_loans;
CREATE POLICY welfare_loans_update ON welfare_loans FOR UPDATE TO mrs_app
  USING (app_user_role() = 'director');

-- ----------------------------------------------------------------
-- welfare_repayments policies
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS welfare_repayments_select ON welfare_repayments;
CREATE POLICY welfare_repayments_select ON welfare_repayments FOR SELECT TO mrs_app
  USING (
    app_user_role() = 'director'
    OR app_has_privilege('record_welfare')
  );

DROP POLICY IF EXISTS welfare_repayments_insert ON welfare_repayments;
CREATE POLICY welfare_repayments_insert ON welfare_repayments FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() = 'director'
    OR app_has_privilege('record_welfare')
  );

-- ----------------------------------------------------------------
-- welfare_settings policies
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS welfare_settings_select ON welfare_settings;
CREATE POLICY welfare_settings_select ON welfare_settings FOR SELECT TO mrs_app
  USING (app_user_role() = 'director');

DROP POLICY IF EXISTS welfare_settings_update ON welfare_settings;
CREATE POLICY welfare_settings_update ON welfare_settings FOR UPDATE TO mrs_app
  USING (app_user_role() = 'director');
