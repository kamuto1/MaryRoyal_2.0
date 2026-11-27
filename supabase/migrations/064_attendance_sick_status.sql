-- Expand attendance marks to include learners who are sick.
-- Existing attendance records are retained; this does not change access policies.
ALTER TABLE attendance_records
  DROP CONSTRAINT IF EXISTS attendance_records_status_check;

ALTER TABLE attendance_records
  ADD CONSTRAINT attendance_records_status_check
  CHECK (status IN ('present', 'absent', 'sick'));
