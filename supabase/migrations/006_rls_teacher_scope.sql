CREATE OR REPLACE FUNCTION app_can_access_class(target_class UUID, target_subject UUID DEFAULT NULL) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN app_user_role() IN ('developer','director','head_teacher','deputy','secretary','accountant') THEN TRUE
    WHEN app_user_role() IN ('teacher','senior_teacher') THEN EXISTS (
      SELECT 1 FROM classes c WHERE c.id = target_class AND c.class_teacher_id = app_user_id()
    ) OR EXISTS (
      SELECT 1 FROM class_subjects cs WHERE cs.class_id = target_class AND cs.teacher_id = app_user_id()
        AND (target_subject IS NULL OR cs.subject_id = target_subject)
    )
    WHEN app_user_role() = 'learner' THEN EXISTS (
      SELECT 1 FROM learners l WHERE l.user_id = app_user_id() AND l.class_id = target_class
    )
    WHEN app_user_role() = 'parent' THEN EXISTS (
      SELECT 1 FROM learners l JOIN learner_guardians lg ON lg.learner_id = l.id
      JOIN guardians g ON g.id = lg.guardian_id
      WHERE g.user_id = app_user_id() AND l.class_id = target_class
    )
    ELSE FALSE END
$$;

CREATE OR REPLACE FUNCTION app_can_access_curriculum(target_grade INTEGER, target_subject TEXT) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT app_user_role() IN ('developer','director','head_teacher','deputy') OR EXISTS (
    SELECT 1 FROM classes c JOIN class_subjects cs ON cs.class_id = c.id
    JOIN subjects s ON s.id = cs.subject_id
    WHERE c.grade = target_grade AND LOWER(s.name) = LOWER(target_subject) AND cs.teacher_id = app_user_id()
  )
$$;

DROP POLICY IF EXISTS class_subjects_access ON class_subjects;
CREATE POLICY class_subjects_access ON class_subjects FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','deputy','secretary','accountant')
    OR teacher_id = app_user_id() OR app_can_access_class(class_id));

DROP POLICY IF EXISTS curriculum_items_read ON curriculum_items;
CREATE POLICY curriculum_items_read ON curriculum_items FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer','head_teacher','director','deputy')
    OR (app_user_role() IN ('teacher','senior_teacher') AND approved_at IS NOT NULL
      AND superseded_at IS NULL AND app_can_access_curriculum(grade, subject)));

CREATE OR REPLACE FUNCTION app_can_access_scheme(target_scheme UUID) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM schemes s WHERE s.id = target_scheme AND
    ((s.teacher_id = app_user_id() AND app_can_access_class(s.class_id, s.subject_id))
     OR app_user_role() IN ('developer','director','head_teacher','deputy')))
$$;

DROP POLICY IF EXISTS schemes_access ON schemes;
CREATE POLICY schemes_access ON schemes FOR SELECT TO mrs_app
  USING ((teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
    OR app_user_role() IN ('developer','director','head_teacher','deputy'));
DROP POLICY IF EXISTS lesson_plans_access ON lesson_plans;
CREATE POLICY lesson_plans_access ON lesson_plans FOR SELECT TO mrs_app
  USING ((teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id))
    OR app_user_role() IN ('developer','director','head_teacher','deputy'));
CREATE OR REPLACE FUNCTION app_can_access_import_job(target_job UUID) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM import_jobs j WHERE j.id = target_job AND
    ((j.uploaded_by = app_user_id() AND app_can_access_class(j.class_id, j.subject_id))
     OR app_user_role() IN ('developer','director','head_teacher','deputy','accountant')))
$$;
DROP POLICY IF EXISTS import_jobs_access ON import_jobs;
CREATE POLICY import_jobs_access ON import_jobs FOR SELECT TO mrs_app
  USING ((uploaded_by = app_user_id() AND app_can_access_class(class_id, subject_id))
    OR app_user_role() IN ('developer','director','head_teacher','deputy','accountant'));
