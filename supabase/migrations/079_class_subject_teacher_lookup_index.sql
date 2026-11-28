-- pg-delta: transaction=false
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_class_subjects_teacher_class_subject
  ON class_subjects (teacher_id, class_id, subject_id)
  WHERE teacher_id IS NOT NULL;
