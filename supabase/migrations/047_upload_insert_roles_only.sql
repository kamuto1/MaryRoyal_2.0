-- Allow every upload role to insert its own pending design regardless of the
-- source_type label chosen by the form. Role and ownership are the real rules.
DROP POLICY IF EXISTS curriculum_sources_insert ON curriculum_sources;
CREATE POLICY curriculum_sources_insert ON curriculum_sources FOR INSERT TO mrs_app
  WITH CHECK (
    uploaded_by = app_user_id()
    AND status = 'pending'
    AND app_user_role() IN ('developer', 'head_teacher', 'deputy', 'senior_teacher')
  );
