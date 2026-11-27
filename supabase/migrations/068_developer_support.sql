CREATE SEQUENCE IF NOT EXISTS developer_support_ticket_no_seq;
GRANT USAGE, SELECT ON SEQUENCE developer_support_ticket_no_seq TO mrs_app;

CREATE TABLE developer_support_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id UUID NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  subject TEXT NOT NULL CHECK (char_length(btrim(subject)) BETWEEN 3 AND 160),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'urgent')),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'waiting_user', 'awaiting_confirmation', 'awaiting_developer', 'resolved')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX idx_developer_support_conversations_requester
  ON developer_support_conversations (requester_id, updated_at DESC);
CREATE INDEX idx_developer_support_conversations_open
  ON developer_support_conversations (status, priority, updated_at DESC)
  WHERE status <> 'resolved';

CREATE TABLE developer_support_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES developer_support_conversations(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  body TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 4000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_developer_support_messages_thread
  ON developer_support_messages (conversation_id, created_at, id);

CREATE TABLE developer_support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_number TEXT NOT NULL UNIQUE DEFAULT (
    'MRS-SUP-' || TO_CHAR(CURRENT_DATE, 'YYYY') || '-' ||
    LPAD(nextval('developer_support_ticket_no_seq')::TEXT, 6, '0')
  ),
  conversation_id UUID NOT NULL UNIQUE
    REFERENCES developer_support_conversations(id) ON DELETE RESTRICT,
  requester_id UUID NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  subject TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('normal', 'urgent')),
  resolution_summary TEXT NOT NULL,
  conversation_snapshot JSONB NOT NULL,
  resolved_by UUID NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  resolved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_developer_support_tickets_resolved
  ON developer_support_tickets (resolved_at DESC);

ALTER TABLE developer_support_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_support_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE developer_support_tickets ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON developer_support_conversations TO mrs_app;
GRANT SELECT, INSERT ON developer_support_messages TO mrs_app;
GRANT SELECT, INSERT ON developer_support_tickets TO mrs_app;

CREATE POLICY developer_support_conversations_read
  ON developer_support_conversations FOR SELECT TO mrs_app
  USING (requester_id = app_user_id() OR app_user_role() = 'developer');

CREATE POLICY developer_support_conversations_create
  ON developer_support_conversations FOR INSERT TO mrs_app
  WITH CHECK (requester_id = app_user_id() AND app_user_role() <> 'developer');

CREATE POLICY developer_support_conversations_update
  ON developer_support_conversations FOR UPDATE TO mrs_app
  USING (
    app_user_role() = 'developer'
    OR (requester_id = app_user_id() AND status <> 'resolved')
  )
  WITH CHECK (
    app_user_role() = 'developer'
    OR (requester_id = app_user_id() AND status <> 'resolved')
  );

CREATE POLICY developer_support_messages_read
  ON developer_support_messages FOR SELECT TO mrs_app
  USING (
    app_user_role() = 'developer'
    OR EXISTS (
      SELECT 1
      FROM developer_support_conversations conversation
      WHERE conversation.id = conversation_id
        AND conversation.requester_id = app_user_id()
    )
  );

CREATE POLICY developer_support_messages_create
  ON developer_support_messages FOR INSERT TO mrs_app
  WITH CHECK (
    author_id = app_user_id()
    AND EXISTS (
      SELECT 1
      FROM developer_support_conversations conversation
      WHERE conversation.id = conversation_id
        AND conversation.status <> 'resolved'
        AND (
          app_user_role() = 'developer'
          OR (
            app_user_role() <> 'developer'
            AND conversation.requester_id = app_user_id()
          )
        )
    )
  );

CREATE POLICY developer_support_tickets_developer_read
  ON developer_support_tickets FOR SELECT TO mrs_app
  USING (app_user_role() = 'developer');

CREATE POLICY developer_support_tickets_developer_create
  ON developer_support_tickets FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() = 'developer');
