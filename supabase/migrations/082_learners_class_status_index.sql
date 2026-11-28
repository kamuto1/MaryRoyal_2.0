-- pg-delta: transaction=false
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_learners_class_status
  ON learners (class_id, status);
