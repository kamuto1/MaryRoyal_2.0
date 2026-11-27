-- DEC-056/DEC-058: add only the missing columns to the project's own tables.
ALTER TABLE curriculum_sources
  ADD COLUMN IF NOT EXISTS uploaded_by_role TEXT,
  ADD COLUMN IF NOT EXISTS uploaded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS lessons_per_week INTEGER;
UPDATE curriculum_sources SET uploaded_at = COALESCE(uploaded_at, created_at) WHERE uploaded_at IS NULL;

ALTER TABLE curriculum_items
  ADD COLUMN IF NOT EXISTS recommended_lessons INTEGER,
  ADD COLUMN IF NOT EXISTS appendix_resources TEXT,
  ADD COLUMN IF NOT EXISTS appendix_assessments TEXT;

ALTER TABLE schemes
  ADD COLUMN IF NOT EXISTS design_id UUID REFERENCES curriculum_sources(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE scheme_weeks
  ADD COLUMN IF NOT EXISTS lesson_number INTEGER NOT NULL DEFAULT 1;
ALTER TABLE lesson_plans
  ADD COLUMN IF NOT EXISTS scheme_entry_id UUID REFERENCES scheme_weeks(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE schemes DROP CONSTRAINT IF EXISTS schemes_status_check;
ALTER TABLE schemes ADD CONSTRAINT schemes_status_check
  CHECK (status IN ('draft','saved','submitted','pending_approval','approved','returned'));

DROP INDEX IF EXISTS idx_schemes_design_term_year;
CREATE UNIQUE INDEX idx_schemes_design_term_year
  ON schemes (design_id, term, year, version) WHERE design_id IS NOT NULL;

-- When a design changes identity or is archived, archive its descendants so no
-- lesson plan can point at a different or missing scheme.
CREATE OR REPLACE FUNCTION archive_design_descendants() RETURNS TRIGGER AS $$
BEGIN
  IF (OLD.grade IS DISTINCT FROM NEW.grade OR OLD.subject IS DISTINCT FROM NEW.subject
      OR OLD.file_hash IS DISTINCT FROM NEW.file_hash OR NEW.archived = TRUE)
     AND (OLD.grade IS DISTINCT FROM NEW.grade OR OLD.subject IS DISTINCT FROM NEW.subject
          OR OLD.file_hash IS DISTINCT FROM NEW.file_hash OR OLD.archived <> NEW.archived) THEN
    UPDATE schemes SET archived=TRUE, archived_at=NOW(),
      archived_reason='Design changed or archived by DEC-058'
      WHERE design_id=NEW.id AND archived=FALSE;
    UPDATE scheme_weeks SET archived=TRUE, archived_at=NOW(),
      archived_reason='Scheme archived with its design by DEC-058'
      WHERE archived=FALSE AND scheme_id IN (SELECT id FROM schemes WHERE design_id=NEW.id AND archived=TRUE);
    UPDATE lesson_plans SET archived=TRUE, archived_at=NOW(),
      archived_reason='Lesson plan archived with its design by DEC-058'
      WHERE archived=FALSE AND scheme_entry_id IN (
        SELECT sw.id FROM scheme_weeks sw JOIN schemes s ON s.id=sw.scheme_id
        WHERE s.design_id=NEW.id AND s.archived=TRUE);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS archive_design_descendants ON curriculum_sources;
CREATE TRIGGER archive_design_descendants
  AFTER UPDATE ON curriculum_sources
  FOR EACH ROW EXECUTE FUNCTION archive_design_descendants();
