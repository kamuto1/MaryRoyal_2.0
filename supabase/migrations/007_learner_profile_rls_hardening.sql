-- Keep class visibility from widening individual learner visibility for learners and parents.
DROP POLICY IF EXISTS learners_read ON learners;
CREATE POLICY learners_read ON learners FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer','director','head_teacher','deputy','secretary','accountant')
    OR (app_user_role() IN ('teacher','senior_teacher') AND app_can_access_class(class_id))
    OR user_id = app_user_id()
    OR app_is_parent_of_learner(id)
  );

-- A user may edit their own contact/profile fields, but cannot grant themselves a new role or reactivate an account.
CREATE OR REPLACE FUNCTION protect_profile_authority_fields() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.id = app_user_id() AND app_user_role() <> 'director'
     AND (NEW.role IS DISTINCT FROM OLD.role OR NEW.status IS DISTINCT FROM OLD.status) THEN
    RAISE EXCEPTION 'Only a Director may change profile role or status';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS profiles_protect_authority_fields ON profiles;
CREATE TRIGGER profiles_protect_authority_fields
  BEFORE UPDATE ON profiles
  FOR EACH ROW EXECUTE FUNCTION protect_profile_authority_fields();
