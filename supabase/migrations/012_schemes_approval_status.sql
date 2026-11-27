-- Migration 012: Expand schemes and lesson_plans status check constraints for approval workflow
-- Supports 'draft', 'saved', 'submitted', 'approved', 'returned'

ALTER TABLE schemes DROP CONSTRAINT IF EXISTS schemes_status_check;
ALTER TABLE schemes ADD CONSTRAINT schemes_status_check CHECK (status IN ('draft', 'saved', 'submitted', 'approved', 'returned'));

ALTER TABLE lesson_plans DROP CONSTRAINT IF EXISTS lesson_plans_status_check;
ALTER TABLE lesson_plans ADD CONSTRAINT lesson_plans_status_check CHECK (status IN ('draft', 'saved', 'submitted', 'approved', 'returned'));

-- Grants for mrs_app
GRANT ALL ON user_notifications TO mrs_app;
GRANT ALL ON daily_register_downloads TO mrs_app;

ALTER TABLE user_notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_notifications_all ON user_notifications;
CREATE POLICY user_notifications_all ON user_notifications
  FOR ALL
  TO mrs_app
  USING (TRUE)
  WITH CHECK (TRUE);

