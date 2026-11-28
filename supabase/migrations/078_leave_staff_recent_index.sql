-- pg-delta: transaction=false
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_leave_requests_staff_recent
  ON leave_requests (staff_id, created_at DESC);
