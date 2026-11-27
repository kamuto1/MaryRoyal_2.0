-- Attendance registers: teacher submission and deputy confirmation.
-- A confirmed register is read-only for every role.
ALTER TABLE attendance_registers
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS confirmed_by UUID REFERENCES profiles(id);

UPDATE attendance_registers SET submitted_at = COALESCE(submitted_at, created_at, NOW()) WHERE submitted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_attendance_registers_confirmed ON attendance_registers(confirmed_at);
