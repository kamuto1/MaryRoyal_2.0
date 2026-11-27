-- DEC-047: every staff member may view any class's list, timetable and
-- subjects. Write policies keep using app_can_access_class, so marking, marks
-- and learner profiles remain limited to classes the teacher teaches or leads.
CREATE OR REPLACE FUNCTION app_can_view_class(target_class UUID)
RETURNS BOOLEAN AS $$
BEGIN
  IF app_user_role() IN (
    'developer','director','head_teacher','deputy','teacher','senior_teacher',
    'secretary','accountant','non_teaching_staff'
  ) THEN
    RETURN TRUE;
  END IF;
  RETURN app_can_access_class(target_class);
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER;

DROP POLICY IF EXISTS classes_access ON classes;
CREATE POLICY classes_access ON classes FOR SELECT TO mrs_app
  USING (app_can_view_class(id));

DROP POLICY IF EXISTS class_subjects_access ON class_subjects;
CREATE POLICY class_subjects_access ON class_subjects FOR SELECT TO mrs_app
  USING (app_can_view_class(class_id));

DROP POLICY IF EXISTS timetable_read ON timetable_slots;
CREATE POLICY timetable_read ON timetable_slots FOR SELECT TO mrs_app
  USING (app_can_view_class(class_id));
