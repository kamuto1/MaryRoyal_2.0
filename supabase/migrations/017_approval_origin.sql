-- Track how a curriculum item was approved. Script approvals are never valid;
-- approval must be recorded against a named Head Teacher or Developer.
ALTER TABLE curriculum_items
  ADD COLUMN IF NOT EXISTS approval_origin TEXT NOT NULL DEFAULT 'human';

UPDATE curriculum_items
SET approval_origin = 'script'
WHERE source_text IS NOT NULL
  AND approved_at IS NOT NULL
  AND approved_by IN (SELECT id FROM profiles WHERE username = 'headteacher');
