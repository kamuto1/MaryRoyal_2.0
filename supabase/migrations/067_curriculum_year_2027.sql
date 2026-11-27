DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM curriculum_schemes old_scheme
    JOIN curriculum_schemes new_scheme
      ON new_scheme.grade = old_scheme.grade
     AND LOWER(new_scheme.subject) = LOWER(old_scheme.subject)
     AND new_scheme.year = 2027
    WHERE old_scheme.grade BETWEEN 1 AND 3
      AND old_scheme.year = 2026
      AND (
        (old_scheme.subject = new_scheme.subject AND old_scheme.version = new_scheme.version)
        OR (old_scheme.status = 'active' AND new_scheme.status = 'active')
      )
  ) THEN
    RAISE EXCEPTION 'Grade 1-3 curriculum year update conflicts with an existing 2027 scheme.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM curriculum_scheme_documents old_document
    JOIN curriculum_scheme_documents new_document
      ON new_document.grade = old_document.grade
     AND LOWER(new_document.subject) = LOWER(old_document.subject)
     AND new_document.term = old_document.term
     AND new_document.year = 2027
     AND new_document.file_hash = old_document.file_hash
    WHERE old_document.grade BETWEEN 1 AND 3
      AND old_document.year = 2026
  ) THEN
    RAISE EXCEPTION 'Grade 1-3 curriculum document year update conflicts with an existing 2027 document.';
  END IF;
END
$$;

UPDATE curriculum_sources
SET year = 2027
WHERE grade BETWEEN 1 AND 3 AND year = 2026;

UPDATE curriculum_schemes
SET year = 2027,
    title = REPLACE(title, '2026', '2027'),
    updated_at = NOW()
WHERE grade BETWEEN 1 AND 3 AND year = 2026;

UPDATE curriculum_lessons lessons
SET year = 2027
FROM curriculum_schemes schemes
WHERE lessons.scheme_id = schemes.id
  AND schemes.grade BETWEEN 1 AND 3
  AND schemes.year = 2027
  AND lessons.year = 2026;

UPDATE curriculum_scheme_documents
SET year = 2027
WHERE grade BETWEEN 1 AND 3 AND year = 2026;
