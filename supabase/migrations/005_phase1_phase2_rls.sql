-- Application queries assume a principal in app.user_id / app.role and run
-- after SET LOCAL ROLE mrs_app. Migrations and session-store connections remain
-- on the administrative connection.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mrs_app') THEN
    CREATE ROLE mrs_app NOLOGIN;
  END IF;
END $$;

ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
ALTER TABLE profiles ADD CONSTRAINT profiles_role_check
  CHECK (role IN ('developer','director','head_teacher','deputy','senior_teacher','teacher','non_teaching_staff','secretary','accountant','learner','parent'));

CREATE OR REPLACE FUNCTION app_user_id() RETURNS UUID
LANGUAGE SQL STABLE AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;
CREATE OR REPLACE FUNCTION app_user_role() RETURNS TEXT
LANGUAGE SQL STABLE AS $$ SELECT COALESCE(NULLIF(current_setting('app.role', true), ''), 'anonymous') $$;
CREATE OR REPLACE FUNCTION app_is_parent_of_learner(target_learner UUID) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM guardians g JOIN learner_guardians lg ON lg.guardian_id = g.id
    WHERE g.user_id = app_user_id() AND lg.learner_id = target_learner
  )
$$;
CREATE OR REPLACE FUNCTION app_is_own_learner(target_learner UUID) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM learners l WHERE l.id = target_learner AND l.user_id = app_user_id())
$$;
CREATE OR REPLACE FUNCTION app_can_access_class(target_class UUID, target_subject UUID DEFAULT NULL) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN app_user_role() IN ('developer','director','head_teacher','deputy','senior_teacher','secretary','accountant') THEN TRUE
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
CREATE OR REPLACE FUNCTION app_can_access_scheme(target_scheme UUID) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM schemes s WHERE s.id = target_scheme AND
    (s.teacher_id = app_user_id() OR app_user_role() IN ('developer','director','head_teacher','deputy')))
$$;
CREATE OR REPLACE FUNCTION app_can_access_import_job(target_job UUID) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM import_jobs j WHERE j.id = target_job AND
    (j.uploaded_by = app_user_id() OR app_user_role() IN ('developer','director','head_teacher','deputy','accountant')))
$$;
CREATE OR REPLACE FUNCTION app_can_access_attendance(target_register UUID, target_learner UUID) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM attendance_registers ar
    WHERE ar.id = target_register AND app_can_access_class(ar.class_id)
  ) OR app_is_own_learner(target_learner) OR app_is_parent_of_learner(target_learner)
$$;

DO $$ DECLARE t TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY[
    'profiles','classes','subjects','class_subjects','learners','guardians','learner_guardians','admissions',
    'timetable_slots','attendance_registers','attendance_records','curriculum_sources','curriculum_candidates',
    'curriculum_items','curriculum_approvals','ratings','coverage_entries','schemes','scheme_weeks','lesson_plans',
    'exams','rubrics','marks','import_jobs','import_rows','fee_structures','payments','receipts','staff_payroll',
    'leave_requests','leave_decisions','feedback_submissions','complaints','pilot_feedback_items','pilot_reports',
    'audit_log','session','feedback_rate_limits'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO mrs_app', t);
  END LOOP;
END $$;
GRANT USAGE ON SCHEMA public TO mrs_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO mrs_app;

CREATE POLICY profiles_read ON profiles FOR SELECT TO mrs_app
  USING (id = app_user_id() OR app_user_role() IN ('developer','director','head_teacher','deputy','senior_teacher','teacher','secretary','accountant','non_teaching_staff'));
CREATE POLICY profiles_write ON profiles FOR ALL TO mrs_app
  USING (app_user_role() = 'director' OR id = app_user_id())
  WITH CHECK (app_user_role() = 'director' OR id = app_user_id());

CREATE POLICY classes_access ON classes FOR SELECT TO mrs_app USING (app_can_access_class(id));
CREATE POLICY classes_write ON classes FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','deputy'))
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher','deputy'));
CREATE POLICY subjects_read ON subjects FOR SELECT TO mrs_app USING (app_user_role() <> 'anonymous');
CREATE POLICY subjects_write ON subjects FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','deputy'))
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher','deputy'));
CREATE POLICY class_subjects_access ON class_subjects FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','deputy','senior_teacher','secretary','accountant')
    OR teacher_id = app_user_id() OR app_can_access_class(class_id));
CREATE POLICY class_subjects_write ON class_subjects FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher'))
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher'));

CREATE POLICY learners_read ON learners FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','deputy','secretary','accountant')
    OR app_can_access_class(class_id) OR user_id = app_user_id() OR app_is_parent_of_learner(id));
CREATE POLICY learners_write ON learners FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher','secretary'));
CREATE POLICY learners_update ON learners FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','secretary'))
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher','secretary'));
CREATE POLICY guardians_read ON guardians FOR SELECT TO mrs_app
  USING (user_id = app_user_id() OR app_user_role() IN ('developer','director','head_teacher','deputy','secretary','accountant'));
CREATE POLICY guardians_write ON guardians FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','secretary'))
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher','secretary'));
CREATE POLICY learner_guardians_read ON learner_guardians FOR SELECT TO mrs_app
  USING (app_is_parent_of_learner(learner_id) OR app_user_role() IN ('developer','director','head_teacher','deputy','secretary','accountant'));
CREATE POLICY learner_guardians_write ON learner_guardians FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','secretary'))
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher','secretary'));
CREATE POLICY admissions_access ON admissions FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','secretary') OR submitted_by = app_user_id())
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher','secretary') OR submitted_by = app_user_id());

CREATE POLICY timetable_read ON timetable_slots FOR SELECT TO mrs_app USING (app_can_access_class(class_id));
CREATE POLICY timetable_write ON timetable_slots FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','deputy'))
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher','deputy'));
CREATE POLICY attendance_register_access ON attendance_registers FOR ALL TO mrs_app
  USING (app_can_access_class(class_id)) WITH CHECK (app_can_access_class(class_id));
CREATE POLICY attendance_records_access ON attendance_records FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','deputy') OR app_can_access_attendance(register_id, learner_id))
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher','deputy') OR EXISTS (
    SELECT 1 FROM attendance_registers ar WHERE ar.id = register_id AND app_can_access_class(ar.class_id)));

CREATE POLICY curriculum_sources_access ON curriculum_sources FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','head_teacher')) WITH CHECK (app_user_role() IN ('developer','head_teacher'));
CREATE POLICY curriculum_candidates_access ON curriculum_candidates FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','head_teacher')) WITH CHECK (app_user_role() IN ('developer','head_teacher'));
CREATE POLICY curriculum_items_read ON curriculum_items FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer','head_teacher','director','deputy')
    OR (app_user_role() IN ('teacher','senior_teacher') AND approved_at IS NOT NULL AND superseded_at IS NULL));
CREATE POLICY curriculum_items_write ON curriculum_items FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','head_teacher')) WITH CHECK (app_user_role() IN ('developer','head_teacher'));
CREATE POLICY curriculum_approvals_access ON curriculum_approvals FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','head_teacher')) WITH CHECK (app_user_role() IN ('developer','head_teacher'));
CREATE POLICY ratings_access ON ratings FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','deputy')
    OR (app_user_role() IN ('teacher','senior_teacher') AND app_can_access_class(class_id))
    OR app_is_own_learner(learner_id) OR app_is_parent_of_learner(learner_id));
CREATE POLICY ratings_write ON ratings FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('developer','head_teacher') OR
    (app_user_role() IN ('teacher','senior_teacher') AND rated_by = app_user_id() AND app_can_access_class(class_id)));
CREATE POLICY ratings_update ON ratings FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer','head_teacher') OR (rated_by = app_user_id() AND app_can_access_class(class_id)))
  WITH CHECK (app_user_role() IN ('developer','head_teacher') OR (rated_by = app_user_id() AND app_can_access_class(class_id)));
CREATE POLICY coverage_access ON coverage_entries FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','deputy') OR app_can_access_class(class_id));
CREATE POLICY coverage_write ON coverage_entries FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','head_teacher') OR (teacher_id = app_user_id() AND app_can_access_class(class_id)))
  WITH CHECK (app_user_role() IN ('developer','head_teacher') OR (teacher_id = app_user_id() AND app_can_access_class(class_id)));

CREATE POLICY schemes_access ON schemes FOR SELECT TO mrs_app
  USING (teacher_id = app_user_id() OR app_user_role() IN ('developer','director','head_teacher','deputy'));
CREATE POLICY schemes_write ON schemes FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('developer','head_teacher') OR
    (app_user_role() IN ('teacher','senior_teacher') AND teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id)));
CREATE POLICY schemes_update ON schemes FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer','head_teacher') OR (teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id)))
  WITH CHECK (app_user_role() IN ('developer','head_teacher') OR (teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id)));
CREATE POLICY scheme_weeks_access ON scheme_weeks FOR SELECT TO mrs_app USING (app_can_access_scheme(scheme_id));
CREATE POLICY scheme_weeks_write ON scheme_weeks FOR ALL TO mrs_app
  USING (app_can_access_scheme(scheme_id)) WITH CHECK (app_can_access_scheme(scheme_id));
CREATE POLICY lesson_plans_access ON lesson_plans FOR SELECT TO mrs_app
  USING (teacher_id = app_user_id() OR app_user_role() IN ('developer','director','head_teacher','deputy'));
CREATE POLICY lesson_plans_write ON lesson_plans FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('developer','head_teacher') OR
    (app_user_role() IN ('teacher','senior_teacher') AND teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id)));
CREATE POLICY lesson_plans_update ON lesson_plans FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer','head_teacher') OR (teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id)))
  WITH CHECK (app_user_role() IN ('developer','head_teacher') OR (teacher_id = app_user_id() AND app_can_access_class(class_id, subject_id)));

CREATE POLICY exams_access ON exams FOR SELECT TO mrs_app
  USING ((app_user_role() IN ('teacher','senior_teacher') AND status = 'active') OR
    app_user_role() IN ('developer','director','head_teacher','deputy','accountant','secretary','learner','parent'));
CREATE POLICY exams_write ON exams FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','deputy')) WITH CHECK (app_user_role() IN ('developer','deputy'));
CREATE POLICY rubrics_access ON rubrics FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','deputy','accountant','secretary','teacher','senior_teacher','learner','parent'));
CREATE POLICY rubrics_write ON rubrics FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','deputy')) WITH CHECK (app_user_role() IN ('developer','deputy'));
CREATE POLICY marks_access ON marks FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','deputy') OR
    (app_user_role() IN ('teacher','senior_teacher') AND app_can_access_class(class_id, subject_id)) OR
    app_is_own_learner(learner_id) OR app_is_parent_of_learner(learner_id));
CREATE POLICY marks_write ON marks FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('developer','deputy','head_teacher') OR
    (app_user_role() IN ('teacher','senior_teacher') AND entered_by = app_user_id() AND app_can_access_class(class_id, subject_id)));
CREATE POLICY marks_update ON marks FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer','deputy','head_teacher') OR (entered_by = app_user_id() AND app_can_access_class(class_id, subject_id)))
  WITH CHECK (app_user_role() IN ('developer','deputy','head_teacher') OR (entered_by = app_user_id() AND app_can_access_class(class_id, subject_id)));
CREATE POLICY import_jobs_access ON import_jobs FOR SELECT TO mrs_app
  USING (uploaded_by = app_user_id() OR app_user_role() IN ('developer','director','head_teacher','deputy','accountant'));
CREATE POLICY import_jobs_write ON import_jobs FOR INSERT TO mrs_app
  WITH CHECK (uploaded_by = app_user_id() AND app_can_access_class(class_id, subject_id));
CREATE POLICY import_jobs_update ON import_jobs FOR UPDATE TO mrs_app
  USING (uploaded_by = app_user_id() OR app_user_role() IN ('developer','head_teacher','deputy'))
  WITH CHECK (uploaded_by = app_user_id() OR app_user_role() IN ('developer','head_teacher','deputy'));
CREATE POLICY import_rows_access ON import_rows FOR ALL TO mrs_app
  USING (app_can_access_import_job(job_id)) WITH CHECK (app_can_access_import_job(job_id));

CREATE POLICY fee_structures_read ON fee_structures FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','accountant','secretary','learner','parent'));
CREATE POLICY fee_structures_write ON fee_structures FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','accountant'))
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher','accountant'));
CREATE POLICY payments_read ON payments FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','accountant','secretary') OR
    app_is_own_learner(learner_id) OR app_is_parent_of_learner(learner_id));
CREATE POLICY payments_write ON payments FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','accountant','secretary'))
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher','accountant','secretary'));
CREATE POLICY receipts_read ON receipts FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','accountant','secretary') OR EXISTS (
    SELECT 1 FROM payments p WHERE p.id = payment_id AND (app_is_own_learner(p.learner_id) OR app_is_parent_of_learner(p.learner_id))));
CREATE POLICY receipts_write ON receipts FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','accountant','secretary'))
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher','accountant','secretary'));
-- The task's privacy rule says developers cannot read payroll-private data.
CREATE POLICY staff_payroll_access ON staff_payroll FOR ALL TO mrs_app
  USING (app_user_role() IN ('director','head_teacher','accountant'))
  WITH CHECK (app_user_role() IN ('director','head_teacher','accountant'));

CREATE POLICY leave_requests_access ON leave_requests FOR SELECT TO mrs_app
  USING (staff_id = app_user_id() OR app_user_role() IN ('developer','director','head_teacher'));
CREATE POLICY leave_requests_insert ON leave_requests FOR INSERT TO mrs_app
  WITH CHECK (staff_id = app_user_id());
CREATE POLICY leave_requests_update ON leave_requests FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher') OR staff_id = app_user_id())
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher') OR staff_id = app_user_id());
CREATE POLICY leave_decisions_access ON leave_decisions FOR ALL TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher') OR EXISTS (SELECT 1 FROM leave_requests lr WHERE lr.id = request_id AND lr.staff_id = app_user_id()))
  WITH CHECK (app_user_role() IN ('developer','director','head_teacher') OR EXISTS (SELECT 1 FROM leave_requests lr WHERE lr.id = request_id AND lr.staff_id = app_user_id()));
CREATE POLICY anonymous_feedback_review ON feedback_submissions FOR ALL TO mrs_app
  USING (app_user_role() IN ('director','head_teacher')) WITH CHECK (app_user_role() IN ('director','head_teacher'));
CREATE POLICY anonymous_feedback_submit ON feedback_submissions FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() = 'anonymous');
CREATE POLICY feedback_rate_limit_all ON feedback_rate_limits FOR ALL TO mrs_app USING (TRUE) WITH CHECK (TRUE);
CREATE POLICY complaints_read ON complaints FOR SELECT TO mrs_app
  USING (app_user_role() IN ('director','head_teacher'));
CREATE POLICY complaints_submit ON complaints FOR INSERT TO mrs_app
  WITH CHECK (from_user_id = app_user_id() AND app_user_role() IN ('learner','parent'));
CREATE POLICY complaints_resolve ON complaints FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('director','head_teacher')) WITH CHECK (app_user_role() IN ('director','head_teacher'));
CREATE POLICY pilot_items_access ON pilot_feedback_items FOR ALL TO mrs_app
  USING (app_user_role() IN ('director','head_teacher')) WITH CHECK (app_user_role() IN ('director','head_teacher'));
CREATE POLICY pilot_reports_access ON pilot_reports FOR ALL TO mrs_app
  USING (app_user_role() = 'director') WITH CHECK (app_user_role() = 'director');
CREATE POLICY audit_log_read ON audit_log FOR SELECT TO mrs_app
  USING (app_user_role() IN ('director','developer'));
CREATE POLICY audit_log_insert ON audit_log FOR INSERT TO mrs_app
  WITH CHECK (actor_id = app_user_id());
CREATE POLICY session_access ON session FOR ALL TO mrs_app USING (TRUE) WITH CHECK (TRUE);

