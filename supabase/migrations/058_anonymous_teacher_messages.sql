-- 058: Anonymous private messages from teaching staff to school administration.
--
-- Privacy by design: the message content has no column that can identify, link
-- to or describe the sender. Migration 099 adds only a hash of a random reply
-- access key; do not add an account reference, username, network address,
-- device identifier or sender metadata column. Even the application cannot
-- answer who wrote a message once it has been submitted.
CREATE TABLE IF NOT EXISTS anonymous_teacher_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  body TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread','read','archived')),
  category TEXT CHECK (category IN ('general','concern','suggestion','other'))
);

CREATE INDEX IF NOT EXISTS idx_anonymous_teacher_messages_created
  ON anonymous_teacher_messages (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_anonymous_teacher_messages_status
  ON anonymous_teacher_messages (status);

ALTER TABLE anonymous_teacher_messages ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON anonymous_teacher_messages TO mrs_app;

-- Teaching staff may submit a message. There is no sender column to check, so
-- the insert policy is limited to the two teaching roles that may compose.
DROP POLICY IF EXISTS anonymous_messages_submit ON anonymous_teacher_messages;
CREATE POLICY anonymous_messages_submit ON anonymous_teacher_messages
  FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('teacher', 'senior_teacher'));

-- Only the designated receivers may read the inbox.
DROP POLICY IF EXISTS anonymous_messages_review ON anonymous_teacher_messages;
CREATE POLICY anonymous_messages_review ON anonymous_teacher_messages
  FOR SELECT TO mrs_app
  USING (app_user_role() IN ('director', 'head_teacher', 'deputy'));

-- Receivers may mark messages as read or archived. No sender data is written.
DROP POLICY IF EXISTS anonymous_messages_update ON anonymous_teacher_messages;
CREATE POLICY anonymous_messages_update ON anonymous_teacher_messages
  FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('director', 'head_teacher', 'deputy'))
  WITH CHECK (app_user_role() IN ('director', 'head_teacher', 'deputy'));
