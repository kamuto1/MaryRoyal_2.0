-- Step 5: archive the old populated curriculum instead of deleting it.
ALTER TABLE curriculum_items
  ADD COLUMN IF NOT EXISTS extraction_version TEXT NOT NULL DEFAULT 'legacy';

-- The 2,009 earlier populated items (and any other legacy source-text rows) are
-- superseded by the DEC-061 layout-aware rebuild. Nothing is deleted.
UPDATE curriculum_items
SET superseded_at = COALESCE(superseded_at, NOW()),
    archived = TRUE,
    archived_at = COALESCE(archived_at, NOW()),
    archived_reason = COALESCE(archived_reason, 'Superseded by DEC-061 layout-aware extraction rebuild')
WHERE extraction_version = 'legacy'
  AND source_text IS NOT NULL
  AND superseded_at IS NULL;

-- Schemes and plans attached to a source from the failed extractor are archived
-- with a reason; approved human/test schemes are left untouched.
UPDATE schemes
SET archived = TRUE,
    archived_at = COALESCE(archived_at, NOW()),
    archived_reason = COALESCE(archived_reason, 'Superseded by DEC-061 layout-aware extraction rebuild')
WHERE COALESCE(archived, FALSE) = FALSE
  AND COALESCE(approval_origin, '') NOT IN ('human', 'test')
  AND design_id IS NOT NULL;

UPDATE scheme_weeks
SET archived = TRUE,
    archived_at = COALESCE(archived_at, NOW()),
    archived_reason = COALESCE(archived_reason, 'Superseded by DEC-061 layout-aware extraction rebuild')
WHERE COALESCE(archived, FALSE) = FALSE
  AND scheme_id IN (SELECT id FROM schemes WHERE archived = TRUE);

UPDATE lesson_plans
SET archived = TRUE,
    archived_at = COALESCE(archived_at, NOW()),
    archived_reason = COALESCE(archived_reason, 'Superseded by DEC-061 layout-aware extraction rebuild')
WHERE COALESCE(archived, FALSE) = FALSE
  AND status IN ('draft', 'returned')
  AND scheme_entry_id IN (SELECT id FROM scheme_weeks WHERE archived = TRUE);
