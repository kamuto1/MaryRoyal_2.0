ALTER TABLE exams
  ADD COLUMN IF NOT EXISTS assessment_stage_label TEXT;

ALTER TABLE exams DROP CONSTRAINT IF EXISTS exams_assessment_stage_check;
ALTER TABLE exams ADD CONSTRAINT exams_assessment_stage_check
  CHECK (assessment_stage IN ('opening', 'mid_term', 'end_term', 'custom'));

ALTER TABLE exams DROP CONSTRAINT IF EXISTS exams_assessment_stage_label_check;
ALTER TABLE exams ADD CONSTRAINT exams_assessment_stage_label_check
  CHECK (
    (assessment_stage = 'custom'
      AND assessment_stage_label IS NOT NULL
      AND length(btrim(assessment_stage_label)) BETWEEN 1 AND 80)
    OR (assessment_stage <> 'custom' AND assessment_stage_label IS NULL)
  );
