ALTER TABLE anonymous_teacher_messages
  ADD COLUMN IF NOT EXISTS reply_key_hash TEXT
    CHECK (reply_key_hash IS NULL OR reply_key_hash ~ '^[0-9a-f]{64}$');

CREATE UNIQUE INDEX IF NOT EXISTS idx_anonymous_teacher_message_reply_key
  ON anonymous_teacher_messages (reply_key_hash)
  WHERE reply_key_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS anonymous_teacher_message_replies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES anonymous_teacher_messages(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_anonymous_message_replies_message_created
  ON anonymous_teacher_message_replies (message_id, created_at);

ALTER TABLE anonymous_teacher_message_replies ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON anonymous_teacher_message_replies TO mrs_app;

CREATE POLICY anonymous_message_replies_read ON anonymous_teacher_message_replies
  FOR SELECT TO mrs_app
  USING (app_user_role() IN ('director', 'head_teacher', 'deputy'));

CREATE POLICY anonymous_message_replies_write ON anonymous_teacher_message_replies
  FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('director', 'head_teacher', 'deputy'));

CREATE OR REPLACE FUNCTION get_anonymous_message_thread(p_reply_key_hash TEXT)
RETURNS TABLE (
  message_body TEXT,
  message_category TEXT,
  message_created_at TIMESTAMPTZ,
  reply_body TEXT,
  reply_created_at TIMESTAMPTZ
)
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT m.body, m.category, m.created_at, r.body, r.created_at
  FROM anonymous_teacher_messages m
  LEFT JOIN anonymous_teacher_message_replies r ON r.message_id = m.id
  WHERE m.reply_key_hash = p_reply_key_hash
    AND app_user_role() IN ('teacher', 'senior_teacher')
  ORDER BY r.created_at NULLS FIRST
$$;

REVOKE ALL ON FUNCTION get_anonymous_message_thread(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_anonymous_message_thread(TEXT) TO mrs_app;
