-- Assignment resource images are transient classroom aids. Expire them one
-- week after upload while keeping other teacher resources and learner work.
ALTER TABLE learning_files
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

UPDATE learning_files
SET expires_at = created_at + INTERVAL '7 days'
WHERE file_role = 'assignment_resource'
  AND content_type IN ('image/jpeg', 'image/png', 'image/webp')
  AND expires_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_learning_files_expiring_resources
  ON learning_files (expires_at, id)
  WHERE expires_at IS NOT NULL;
