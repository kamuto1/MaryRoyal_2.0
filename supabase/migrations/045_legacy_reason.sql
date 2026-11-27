-- Make the rebuild reason explicit on legacy rows archived by migration 035.
UPDATE curriculum_items
SET archived_reason = 'Superseded by DEC-061 layout-aware extraction rebuild'
WHERE extraction_version = 'legacy'
  AND source_text IS NOT NULL
  AND archived = TRUE
  AND superseded_at IS NOT NULL
  AND (archived_reason IS NULL OR archived_reason NOT LIKE '%DEC-061%');
