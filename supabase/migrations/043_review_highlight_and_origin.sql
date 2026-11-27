-- Step 3: review evidence (page highlight + failed checks) and approval origin.
ALTER TABLE curriculum_sources
  ADD COLUMN IF NOT EXISTS approval_origin TEXT;

ALTER TABLE curriculum_candidates
  ADD COLUMN IF NOT EXISTS highlight_json JSONB,
  ADD COLUMN IF NOT EXISTS failed_checks JSONB;
