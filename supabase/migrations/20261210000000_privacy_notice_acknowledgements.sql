CREATE TABLE IF NOT EXISTS privacy_notice_acknowledgements (
  profile_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  notice_version TEXT NOT NULL CHECK (length(btrim(notice_version)) > 0),
  acknowledged_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (profile_id, notice_version)
);

ALTER TABLE privacy_notice_acknowledgements ENABLE ROW LEVEL SECURITY;
