-- DEC-061: layout-aware extraction stores structural review state on the source.
ALTER TABLE curriculum_sources
  ADD COLUMN IF NOT EXISTS needs_review BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS structural_checks JSONB;
