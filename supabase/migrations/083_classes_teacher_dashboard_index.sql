-- pg-delta: transaction=false
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_classes_teacher_dashboard
  ON classes (class_teacher_id, id)
  INCLUDE (name, grade)
  WHERE class_teacher_id IS NOT NULL;
