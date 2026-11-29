ALTER TABLE exams
  ADD COLUMN IF NOT EXISTS assessment_stage TEXT;

UPDATE exams
SET assessment_stage = CASE
  WHEN name ~* '(opening|opener|beginning)[[:space:]_-]*(exam|assessment)?'
    OR name ~* '(exam|assessment)[[:space:]_-]*(opening|opener)'
    THEN 'opening'
  WHEN name ~* '(end[[:space:]_-]*of[[:space:]_-]*term|end[[:space:]_-]*term|final)'
    THEN 'end_term'
  ELSE 'mid_term'
END
WHERE assessment_stage IS NULL;

ALTER TABLE exams
  ALTER COLUMN assessment_stage SET DEFAULT 'mid_term',
  ALTER COLUMN assessment_stage SET NOT NULL;

ALTER TABLE exams DROP CONSTRAINT IF EXISTS exams_assessment_stage_check;
ALTER TABLE exams ADD CONSTRAINT exams_assessment_stage_check
  CHECK (assessment_stage IN ('opening', 'mid_term', 'end_term'));

CREATE INDEX IF NOT EXISTS idx_exams_term_report
  ON exams (year, term, assessment_stage);
