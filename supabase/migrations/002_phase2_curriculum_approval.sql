-- Phase 2 curriculum approval lifecycle and missing version/audit timestamps.
ALTER TABLE curriculum_candidates
  DROP CONSTRAINT IF EXISTS curriculum_candidates_proposed_type_check;
UPDATE curriculum_candidates SET proposed_type = 'suggested_assessment' WHERE proposed_type = 'assessment';
ALTER TABLE curriculum_candidates
  ADD CONSTRAINT curriculum_candidates_proposed_type_check
  CHECK (proposed_type IN ('strand','sub_strand','outcome','suggested_assessment'));

ALTER TABLE curriculum_items
  DROP CONSTRAINT IF EXISTS curriculum_items_item_type_check;
UPDATE curriculum_items SET item_type = 'suggested_assessment' WHERE item_type = 'assessment';
ALTER TABLE curriculum_items
  ADD CONSTRAINT curriculum_items_item_type_check
  CHECK (item_type IN ('strand','sub_strand','outcome','suggested_assessment'));

ALTER TABLE schemes ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0);
ALTER TABLE coverage_entries ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE import_rows ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS idx_curriculum_sources_grade_subject ON curriculum_sources(grade, subject);
CREATE INDEX IF NOT EXISTS idx_import_jobs_exam_class_subject ON import_jobs(exam_id, class_id, subject_id);

CREATE TABLE IF NOT EXISTS curriculum_approvals (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  grade INTEGER NOT NULL,
  subject TEXT NOT NULL,
  approved_by UUID NOT NULL REFERENCES profiles(id),
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  withdrawn_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (grade, subject)
);
CREATE INDEX IF NOT EXISTS idx_curriculum_approvals_grade_subject ON curriculum_approvals(grade, subject);

-- Preserve existing approvals when upgrading a database that already contains
-- approved curriculum items.
INSERT INTO curriculum_approvals (grade, subject, approved_by, approved_at)
SELECT grade, subject, approved_by, approved_at
FROM (
  SELECT DISTINCT ON (grade, subject) grade, subject, approved_by, approved_at
  FROM curriculum_items
  WHERE approved_by IS NOT NULL AND approved_at IS NOT NULL
  ORDER BY grade, subject, approved_at DESC
) existing
ON CONFLICT (grade, subject) DO NOTHING;
