CREATE POLICY welfare_contributions_delete_director
  ON welfare_contributions
  FOR DELETE TO mrs_app
  USING (app_user_role() = 'director');
