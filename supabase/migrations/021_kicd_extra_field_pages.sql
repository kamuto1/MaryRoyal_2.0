-- DEC-044: record the page each KICD extra-field line came from, so every
-- stored line can be checked back against its stated page.
ALTER TABLE curriculum_candidates
  ADD COLUMN IF NOT EXISTS extra_field_pages JSONB;

ALTER TABLE curriculum_items
  ADD COLUMN IF NOT EXISTS extra_field_pages JSONB;
