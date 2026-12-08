DROP POLICY IF EXISTS anonymous_messages_review ON anonymous_teacher_messages;
CREATE POLICY anonymous_messages_review ON anonymous_teacher_messages
  FOR SELECT TO mrs_app
  USING (app_user_role() IN ('director', 'head_teacher'));

DROP POLICY IF EXISTS anonymous_messages_update ON anonymous_teacher_messages;
CREATE POLICY anonymous_messages_update ON anonymous_teacher_messages
  FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('director', 'head_teacher'))
  WITH CHECK (app_user_role() IN ('director', 'head_teacher'));

DROP POLICY IF EXISTS anonymous_message_replies_read ON anonymous_teacher_message_replies;
CREATE POLICY anonymous_message_replies_read ON anonymous_teacher_message_replies
  FOR SELECT TO mrs_app
  USING (app_user_role() IN ('director', 'head_teacher'));

DROP POLICY IF EXISTS anonymous_message_replies_write ON anonymous_teacher_message_replies;
CREATE POLICY anonymous_message_replies_write ON anonymous_teacher_message_replies
  FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('director', 'head_teacher'));
