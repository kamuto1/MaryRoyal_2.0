DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM curriculum_lessons old_lesson
    JOIN curriculum_schemes scheme ON scheme.id = old_lesson.scheme_id
    JOIN curriculum_lessons new_lesson
      ON new_lesson.scheme_id = old_lesson.scheme_id
     AND new_lesson.lesson_id = regexp_replace(old_lesson.lesson_id, '^G1-CRE-', 'G1-CHRI-')
    WHERE scheme.grade = 1
      AND scheme.subject IN ('Christian Religious Education', 'Christian Religious Education Activities')
      AND old_lesson.lesson_id LIKE 'G1-CRE-%'
  ) THEN
    RAISE EXCEPTION 'Cannot re-key Grade 1 CRE lesson IDs because CHRI IDs already exist.';
  END IF;
END $$;

ALTER TABLE curriculum_lesson_completions
  DROP CONSTRAINT IF EXISTS curriculum_lesson_completions_scheme_id_lesson_id_fkey;

UPDATE curriculum_lesson_completions completion
SET lesson_id = regexp_replace(completion.lesson_id, '^G1-CRE-', 'G1-CHRI-')
FROM curriculum_schemes scheme
WHERE completion.scheme_id = scheme.id
  AND scheme.grade = 1
  AND scheme.subject IN ('Christian Religious Education', 'Christian Religious Education Activities')
  AND completion.lesson_id LIKE 'G1-CRE-%';

UPDATE curriculum_lessons lesson
SET lesson_id = regexp_replace(lesson.lesson_id, '^G1-CRE-', 'G1-CHRI-'),
    source_text = replace(lesson.source_text, 'G1-CRE-', 'G1-CHRI-')
FROM curriculum_schemes scheme
WHERE lesson.scheme_id = scheme.id
  AND scheme.grade = 1
  AND scheme.subject IN ('Christian Religious Education', 'Christian Religious Education Activities')
  AND lesson.lesson_id LIKE 'G1-CRE-%';

UPDATE curriculum_chunks chunk
SET source_text = replace(chunk.source_text, 'G1-CRE-', 'G1-CHRI-')
FROM curriculum_schemes scheme
WHERE chunk.source_id = scheme.source_id
  AND scheme.grade = 1
  AND scheme.subject IN ('Christian Religious Education', 'Christian Religious Education Activities')
  AND chunk.source_text LIKE '%G1-CRE-%';

UPDATE curriculum_items item
SET source_text = replace(item.source_text, 'G1-CRE-', 'G1-CHRI-')
FROM curriculum_schemes scheme
WHERE item.source_id = scheme.source_id
  AND scheme.grade = 1
  AND scheme.subject IN ('Christian Religious Education', 'Christian Religious Education Activities')
  AND item.source_text LIKE '%G1-CRE-%';

ALTER TABLE curriculum_lesson_completions
  ADD CONSTRAINT curriculum_lesson_completions_scheme_id_lesson_id_fkey
  FOREIGN KEY (scheme_id, lesson_id)
  REFERENCES curriculum_lessons(scheme_id, lesson_id)
  ON DELETE CASCADE;
