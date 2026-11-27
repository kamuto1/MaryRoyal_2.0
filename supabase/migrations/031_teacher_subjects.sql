-- DEC-054: subject allocations for teachers who are not class teachers.
CREATE TABLE IF NOT EXISTS teacher_subjects (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  teacher_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  grade INTEGER,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (teacher_id, subject_id, grade)
);
ALTER TABLE teacher_subjects ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON teacher_subjects TO mrs_app;
DROP POLICY IF EXISTS teacher_subjects_read ON teacher_subjects;
CREATE POLICY teacher_subjects_read ON teacher_subjects FOR SELECT TO mrs_app USING (true);
DROP POLICY IF EXISTS teacher_subjects_write ON teacher_subjects;
CREATE POLICY teacher_subjects_write ON teacher_subjects FOR ALL TO mrs_app
  USING (app_user_role() IN ('director','head_teacher','secretary'))
  WITH CHECK (app_user_role() IN ('director','head_teacher','secretary'));

-- Let grade-scoped allocations reach marks without widening attendance.
CREATE OR REPLACE FUNCTION app_can_teach_subject(target_class UUID, target_subject UUID)
RETURNS BOOLEAN AS $$
DECLARE target_grade INTEGER;
BEGIN
  IF app_can_access_class(target_class, target_subject) THEN RETURN TRUE; END IF;
  SELECT grade INTO target_grade FROM classes WHERE id = target_class;
  RETURN EXISTS (
    SELECT 1 FROM teacher_subjects
    WHERE teacher_id = app_user_id() AND subject_id = target_subject AND grade = target_grade
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE;

DROP POLICY IF EXISTS marks_access ON marks;
CREATE POLICY marks_access ON marks FOR SELECT TO mrs_app
  USING (app_user_role() IN ('developer','director','head_teacher','deputy') OR
    (app_user_role() IN ('teacher','senior_teacher') AND app_can_teach_subject(class_id, subject_id)) OR
    app_is_own_learner(learner_id) OR app_is_parent_of_learner(learner_id));
DROP POLICY IF EXISTS marks_write ON marks;
CREATE POLICY marks_write ON marks FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('developer','deputy','head_teacher') OR
    (app_user_role() IN ('teacher','senior_teacher') AND entered_by = app_user_id()
     AND app_can_teach_subject(class_id, subject_id)));
DROP POLICY IF EXISTS marks_update ON marks;
CREATE POLICY marks_update ON marks FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('developer','deputy','head_teacher') OR
    (entered_by = app_user_id() AND app_can_teach_subject(class_id, subject_id)))
  WITH CHECK (app_user_role() IN ('developer','deputy','head_teacher') OR
    (entered_by = app_user_id() AND app_can_teach_subject(class_id, subject_id)));
