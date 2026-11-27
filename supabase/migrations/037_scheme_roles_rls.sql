-- Step 5: approval rights are enforced in the database, not only in the UI.
CREATE OR REPLACE FUNCTION app_can_approve_scheme(target_scheme UUID, verifier UUID)
RETURNS BOOLEAN AS $$
DECLARE verifier_role TEXT;
BEGIN
  SELECT role INTO verifier_role FROM profiles WHERE id = verifier;
  IF verifier_role NOT IN ('developer','head_teacher','deputy','senior_teacher') THEN
    RETURN FALSE;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM schemes s
    LEFT JOIN curriculum_sources cs ON cs.id = s.design_id
    WHERE s.id = target_scheme
      AND s.archived = FALSE
      AND s.teacher_id <> verifier
      AND (cs.uploaded_by IS NULL OR cs.uploaded_by <> verifier)
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE;
GRANT EXECUTE ON FUNCTION app_can_approve_scheme(UUID, UUID) TO mrs_app;

-- Pending schemes are visible to verifiers; teachers see approved schemes plus
-- their own drafts. The Director sees an approved-only summary.
DROP POLICY IF EXISTS schemes_access ON schemes;
CREATE POLICY schemes_access ON schemes FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer','head_teacher','deputy','senior_teacher')
    OR teacher_id = app_user_id()
    OR (app_user_role() = 'director' AND status = 'approved')
    OR (app_user_role() IN ('teacher','senior_teacher') AND status = 'approved'
        AND EXISTS (
          SELECT 1 FROM teacher_subjects ts WHERE ts.teacher_id = app_user_id()
            AND ts.subject_id = schemes.subject_id
        ))
  );
