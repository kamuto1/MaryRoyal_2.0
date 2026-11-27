-- DEC-050: a new staff account starts with essential fields only. The rest of
-- the profile is completed later by the staff member or an administrator.
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS qualifications TEXT,
  ADD COLUMN IF NOT EXISTS tsc_number TEXT,
  ADD COLUMN IF NOT EXISTS address TEXT,
  ADD COLUMN IF NOT EXISTS photo_path TEXT,
  ADD COLUMN IF NOT EXISTS profile_completed BOOLEAN NOT NULL DEFAULT FALSE;

-- Accounts that existed before this rule already have a full profile.
UPDATE profiles SET profile_completed = TRUE;
