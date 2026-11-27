-- Keep historical curriculum rows for audit and dependent-record traceability,
-- while allowing a withdrawn/incorrect source set to be retired safely.
ALTER TABLE curriculum_items
  ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_curriculum_items_active_scope
  ON curriculum_items (grade, subject, item_type)
  WHERE approved_at IS NOT NULL AND superseded_at IS NULL;
