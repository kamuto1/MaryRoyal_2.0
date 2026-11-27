-- DEC-008: distinguish placeholder pilot items from items taken from the
-- official school feedback file.
ALTER TABLE pilot_feedback_items
  ADD COLUMN IF NOT EXISTS is_placeholder BOOLEAN NOT NULL DEFAULT FALSE;

-- Every item seeded before the official PDF existed is a placeholder.
UPDATE pilot_feedback_items
SET is_placeholder = TRUE
WHERE source_document = 'feedback_from_MRS.pdf';
