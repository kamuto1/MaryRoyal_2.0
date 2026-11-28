-- pg-delta: transaction=false
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_timetable_teacher_day_start
  ON timetable_slots (teacher_id, day_of_week, start_time)
  WHERE teacher_id IS NOT NULL;
