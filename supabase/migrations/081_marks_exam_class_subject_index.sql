-- pg-delta: transaction=false
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_marks_exam_class_subject
  ON marks (exam_id, class_id, subject_id);
