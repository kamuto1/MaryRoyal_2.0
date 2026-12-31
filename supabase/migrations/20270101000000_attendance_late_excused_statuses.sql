-- Keep every attendance mark in the status vocabulary used by the register.
-- This changes only the accepted values; existing marks remain untouched.
ALTER TABLE attendance_records
  DROP CONSTRAINT IF EXISTS attendance_records_status_check;

ALTER TABLE attendance_records
  ADD CONSTRAINT attendance_records_status_check
  CHECK (status IN ('present', 'absent', 'sick', 'late', 'excused'));
