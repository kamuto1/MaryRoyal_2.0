ALTER TABLE school_academic_years
  ADD COLUMN promotion_processed_at TIMESTAMPTZ,
  ADD COLUMN promotion_promoted_count INTEGER NOT NULL DEFAULT 0 CHECK (promotion_promoted_count >= 0),
  ADD COLUMN promotion_graduated_count INTEGER NOT NULL DEFAULT 0 CHECK (promotion_graduated_count >= 0),
  ADD COLUMN promotion_needs_placement_count INTEGER NOT NULL DEFAULT 0 CHECK (promotion_needs_placement_count >= 0);

ALTER TABLE learner_promotion_records
  ADD COLUMN resolved_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  ADD COLUMN resolved_at TIMESTAMPTZ;

GRANT UPDATE ON learner_promotion_records TO mrs_app;

CREATE POLICY learner_promotion_records_resolve
  ON learner_promotion_records FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('director', 'head_teacher'))
  WITH CHECK (app_user_role() IN ('director', 'head_teacher'));
