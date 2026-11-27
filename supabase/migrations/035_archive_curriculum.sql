-- DEC-058: archive superseded curriculum records instead of deleting them.
ALTER TABLE curriculum_sources ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE curriculum_sources ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE curriculum_sources ADD COLUMN IF NOT EXISTS archived_reason TEXT;
ALTER TABLE curriculum_items ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE curriculum_items ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE curriculum_items ADD COLUMN IF NOT EXISTS archived_reason TEXT;
ALTER TABLE schemes ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE schemes ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE schemes ADD COLUMN IF NOT EXISTS archived_reason TEXT;
ALTER TABLE scheme_weeks ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE scheme_weeks ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE scheme_weeks ADD COLUMN IF NOT EXISTS archived_reason TEXT;
ALTER TABLE lesson_plans ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE lesson_plans ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE lesson_plans ADD COLUMN IF NOT EXISTS archived_reason TEXT;
ALTER TABLE coverage_entries ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE coverage_entries ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE coverage_entries ADD COLUMN IF NOT EXISTS archived_reason TEXT;

UPDATE curriculum_sources SET archived=TRUE, archived_at=NOW(),
  archived_reason='Old pipeline source archived by DEC-058 rebuild'
WHERE archived=FALSE AND (processing_status='failed' OR status='rejected');

UPDATE curriculum_items SET archived=TRUE, archived_at=NOW(),
  archived_reason='Old curriculum item archived by DEC-058 rebuild'
WHERE archived=FALSE AND (superseded_at IS NOT NULL OR COALESCE(approval_origin,'human')='script');

UPDATE schemes SET archived=TRUE, archived_at=NOW(),
  archived_reason='Old scheme decision archived by DEC-058 rebuild'
WHERE archived=FALSE AND status IN ('returned','rejected');

UPDATE scheme_weeks SET archived=TRUE, archived_at=NOW(),
  archived_reason='Scheme week archived with its scheme by DEC-058 rebuild'
WHERE archived=FALSE AND scheme_id IN (SELECT id FROM schemes WHERE archived=TRUE);

UPDATE lesson_plans SET archived=TRUE, archived_at=NOW(),
  archived_reason='Lesson plan archived with its scheme by DEC-058 rebuild'
WHERE archived=FALSE AND status IN ('returned','rejected');

UPDATE coverage_entries SET archived=TRUE, archived_at=NOW(),
  archived_reason='Record of work archived with its lesson plan by DEC-058 rebuild'
WHERE archived=FALSE AND sub_strand_id IN (SELECT id FROM curriculum_items WHERE archived=TRUE);
