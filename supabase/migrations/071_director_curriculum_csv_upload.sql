-- Directors may import pending curriculum CSV versions, but this does not
-- grant permission to verify or approve their own uploads.
CREATE POLICY curriculum_sources_director_csv_insert ON curriculum_sources
  FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() = 'director'
    AND uploaded_by = app_user_id()
    AND status = 'pending'
  );

CREATE POLICY curriculum_schemes_director_csv_insert ON curriculum_schemes
  FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() = 'director');

CREATE POLICY curriculum_lessons_director_csv_insert ON curriculum_lessons
  FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() = 'director');

CREATE POLICY curriculum_chunks_director_csv_insert ON curriculum_chunks
  FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() = 'director');

CREATE POLICY curriculum_items_director_csv_insert ON curriculum_items
  FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() = 'director');
