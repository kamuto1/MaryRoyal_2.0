DROP POLICY IF EXISTS exams_access ON exams;
CREATE POLICY exams_access ON exams
  FOR SELECT TO mrs_app
  USING (
    (app_user_role() = 'teacher' AND status = 'active')
    OR app_user_role() IN (
      'developer', 'director', 'head_teacher', 'deputy', 'senior_teacher',
      'accountant', 'secretary', 'learner', 'parent'
    )
  );

DROP POLICY IF EXISTS exams_write ON exams;
CREATE POLICY exams_write ON exams
  FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'))
  WITH CHECK (app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'));

DROP POLICY IF EXISTS marks_access ON marks;
CREATE POLICY marks_access ON marks
  FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher')
    OR (app_user_role() = 'teacher' AND app_can_teach_subject(class_id, subject_id))
    OR app_is_own_learner(learner_id)
    OR app_is_parent_of_learner(learner_id)
  );

DROP POLICY IF EXISTS marks_write ON marks;
CREATE POLICY marks_write ON marks
  FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher')
    OR (
      app_user_role() = 'teacher'
      AND entered_by = app_user_id()
      AND app_can_teach_subject(class_id, subject_id)
    )
  );

DROP POLICY IF EXISTS marks_update ON marks;
CREATE POLICY marks_update ON marks
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher')
    OR (entered_by = app_user_id() AND app_can_teach_subject(class_id, subject_id))
  )
  WITH CHECK (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher')
    OR (entered_by = app_user_id() AND app_can_teach_subject(class_id, subject_id))
  );

DROP POLICY IF EXISTS marks_delete_academic_leaders ON marks;
CREATE POLICY marks_delete_academic_leaders ON marks
  FOR DELETE TO mrs_app
  USING (
    app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher')
    OR (
      app_user_role() = 'teacher'
      AND entered_by = app_user_id()
      AND app_can_teach_subject(class_id, subject_id)
    )
  );

DROP POLICY IF EXISTS learners_read ON learners;
CREATE POLICY learners_read ON learners
  FOR SELECT TO mrs_app
  USING (
    app_user_role() IN (
      'developer', 'director', 'head_teacher', 'deputy', 'senior_teacher',
      'secretary', 'accountant'
    )
    OR (app_user_role() = 'teacher' AND app_can_access_class(class_id))
    OR user_id = app_user_id()
    OR app_is_parent_of_learner(id)
  );

CREATE OR REPLACE FUNCTION app_can_access_import_job(target_job UUID)
RETURNS BOOLEAN LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM import_jobs job
    WHERE job.id = target_job
      AND (
        (job.uploaded_by = app_user_id() AND app_can_access_class(job.class_id, job.subject_id))
        OR app_user_role() IN (
          'developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'accountant'
        )
      )
  )
$$;

DROP POLICY IF EXISTS import_jobs_access ON import_jobs;
CREATE POLICY import_jobs_access ON import_jobs
  FOR SELECT TO mrs_app
  USING (
    (uploaded_by = app_user_id() AND app_can_access_class(class_id, subject_id))
    OR app_user_role() IN (
      'developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'accountant'
    )
  );

DROP POLICY IF EXISTS import_jobs_write ON import_jobs;
CREATE POLICY import_jobs_write ON import_jobs
  FOR INSERT TO mrs_app
  WITH CHECK (
    uploaded_by = app_user_id()
    AND (
      app_user_role() = 'senior_teacher'
      OR app_can_access_class(class_id, subject_id)
    )
  );

DROP POLICY IF EXISTS import_jobs_update ON import_jobs;
CREATE POLICY import_jobs_update ON import_jobs
  FOR UPDATE TO mrs_app
  USING (
    uploaded_by = app_user_id()
    OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher')
  )
  WITH CHECK (
    uploaded_by = app_user_id()
    OR app_user_role() IN ('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher')
  );
