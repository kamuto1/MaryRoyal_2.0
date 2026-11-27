ALTER TABLE curriculum_candidates
  ADD COLUMN IF NOT EXISTS proposed_parent_text TEXT;
