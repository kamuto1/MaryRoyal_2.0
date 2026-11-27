-- DEC-056: a lesson plan may name the approved scheme entry it came from.
ALTER TABLE lesson_plans DROP CONSTRAINT IF EXISTS lesson_plans_source_label_check;
ALTER TABLE lesson_plans ADD CONSTRAINT lesson_plans_source_label_check
  CHECK (source_label IN ('ai-drafted','template','manual')
         OR source_label LIKE 'Approved scheme:%'
         OR source_label LIKE 'Verified design:%');
