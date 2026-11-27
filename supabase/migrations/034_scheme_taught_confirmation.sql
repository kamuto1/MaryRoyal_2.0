-- DEC-054: a teacher confirms they taught a scheme week.
ALTER TABLE scheme_weeks ADD COLUMN IF NOT EXISTS taught_confirmed_at TIMESTAMPTZ;
