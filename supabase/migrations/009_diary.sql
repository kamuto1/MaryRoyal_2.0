-- ============================================================
-- 009_diary.sql — Teacher-to-Parent Diary
-- ============================================================

-- ----------------------------------------------------------------
-- diary_messages
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS diary_messages (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id           UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  subject             TEXT NOT NULL,
  body                TEXT NOT NULL,
  allow_replies       BOOLEAN NOT NULL DEFAULT TRUE,
  grade_wide_class_id UUID REFERENCES classes(id) ON DELETE SET NULL,
  sent_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_diary_messages_sender ON diary_messages(sender_id, sent_at);
CREATE INDEX IF NOT EXISTS idx_diary_messages_class ON diary_messages(grade_wide_class_id);

-- ----------------------------------------------------------------
-- diary_message_learners: maps which learners are targeted
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS diary_message_learners (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES diary_messages(id) ON DELETE CASCADE,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  UNIQUE (message_id, learner_id)
);

CREATE INDEX IF NOT EXISTS idx_diary_msg_learners_msg ON diary_message_learners(message_id);
CREATE INDEX IF NOT EXISTS idx_diary_msg_learners_lrn ON diary_message_learners(learner_id);

-- ----------------------------------------------------------------
-- diary_recipients: deduplicated per (message, guardian)
-- learner_names stores the formatted child name(s) for this guardian
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS diary_recipients (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id    UUID NOT NULL REFERENCES diary_messages(id) ON DELETE CASCADE,
  guardian_id   UUID NOT NULL REFERENCES guardians(id) ON DELETE CASCADE,
  learner_names TEXT NOT NULL,
  read_at       TIMESTAMPTZ,
  UNIQUE (message_id, guardian_id)
);

CREATE INDEX IF NOT EXISTS idx_diary_recipients_msg ON diary_recipients(message_id);
CREATE INDEX IF NOT EXISTS idx_diary_recipients_guardian ON diary_recipients(guardian_id);

-- ----------------------------------------------------------------
-- diary_replies: threaded replies to messages
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS diary_replies (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES diary_messages(id) ON DELETE CASCADE,
  parent_id  UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  body       TEXT NOT NULL,
  sent_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_diary_replies_msg ON diary_replies(message_id, sent_at);

-- ----------------------------------------------------------------
-- diary_skipped: records learners who had no linked guardian
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS diary_skipped (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES diary_messages(id) ON DELETE CASCADE,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  reason     TEXT NOT NULL,
  UNIQUE (message_id, learner_id)
);

-- ================================================================
-- ROW-LEVEL SECURITY
-- ================================================================

ALTER TABLE diary_messages         ENABLE ROW LEVEL SECURITY;
ALTER TABLE diary_message_learners ENABLE ROW LEVEL SECURITY;
ALTER TABLE diary_recipients       ENABLE ROW LEVEL SECURITY;
ALTER TABLE diary_replies          ENABLE ROW LEVEL SECURITY;
ALTER TABLE diary_skipped          ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON diary_messages         TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON diary_message_learners TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON diary_recipients       TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON diary_replies          TO mrs_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON diary_skipped          TO mrs_app;

-- Helper: security definer to avoid circular RLS between messages and recipients
CREATE OR REPLACE FUNCTION app_parent_can_read_diary_message(msg_id UUID) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM diary_recipients dr
    JOIN guardians g ON g.id = dr.guardian_id
    WHERE dr.message_id = msg_id AND g.user_id = app_user_id()
  )
$$;

-- ----------------------------------------------------------------
-- diary_messages policies
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS diary_messages_select ON diary_messages;
CREATE POLICY diary_messages_select ON diary_messages FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('director','head_teacher','deputy')
    OR sender_id = app_user_id()
    OR app_parent_can_read_diary_message(id)
  );

DROP POLICY IF EXISTS diary_messages_insert ON diary_messages;
CREATE POLICY diary_messages_insert ON diary_messages FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('teacher','senior_teacher','deputy','head_teacher','director')
  );

-- ----------------------------------------------------------------
-- diary_recipients policies
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS diary_recipients_select ON diary_recipients;
CREATE POLICY diary_recipients_select ON diary_recipients FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('director','head_teacher','deputy','teacher','senior_teacher')
    OR EXISTS (
      SELECT 1 FROM guardians g WHERE g.id = diary_recipients.guardian_id AND g.user_id = app_user_id()
    )
  );

DROP POLICY IF EXISTS diary_recipients_insert ON diary_recipients;
CREATE POLICY diary_recipients_insert ON diary_recipients FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('teacher','senior_teacher','deputy','head_teacher','director')
  );

DROP POLICY IF EXISTS diary_recipients_update ON diary_recipients;
CREATE POLICY diary_recipients_update ON diary_recipients FOR UPDATE TO mrs_app
  USING (
    EXISTS (
      SELECT 1 FROM guardians g WHERE g.id = diary_recipients.guardian_id AND g.user_id = app_user_id()
    )
    OR app_user_role() IN ('director','head_teacher')
  );

-- ----------------------------------------------------------------
-- diary_replies policies
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS diary_replies_select ON diary_replies;
CREATE POLICY diary_replies_select ON diary_replies FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('director','head_teacher','deputy','teacher','senior_teacher')
    OR parent_id = app_user_id()
  );

DROP POLICY IF EXISTS diary_replies_insert ON diary_replies;
CREATE POLICY diary_replies_insert ON diary_replies FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('parent','director','head_teacher')
  );

-- ----------------------------------------------------------------
-- diary_message_learners policies
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS diary_message_learners_select ON diary_message_learners;
CREATE POLICY diary_message_learners_select ON diary_message_learners FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('director','head_teacher','deputy','teacher','senior_teacher')
  );

DROP POLICY IF EXISTS diary_message_learners_insert ON diary_message_learners;
CREATE POLICY diary_message_learners_insert ON diary_message_learners FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('teacher','senior_teacher','deputy','head_teacher','director')
  );

-- ----------------------------------------------------------------
-- diary_skipped policies
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS diary_skipped_select ON diary_skipped;
CREATE POLICY diary_skipped_select ON diary_skipped FOR SELECT TO mrs_app
  USING (
    app_user_role() IN ('director','head_teacher','deputy','teacher','senior_teacher')
  );

DROP POLICY IF EXISTS diary_skipped_insert ON diary_skipped;
CREATE POLICY diary_skipped_insert ON diary_skipped FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() IN ('teacher','senior_teacher','deputy','head_teacher','director')
  );
