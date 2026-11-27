DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM curriculum_schemes old_scheme
    JOIN curriculum_schemes target_scheme
      ON target_scheme.grade = old_scheme.grade
     AND LOWER(target_scheme.subject) = 'christian religious education activities'
     AND target_scheme.year = old_scheme.year
     AND (
       target_scheme.version = old_scheme.version
       OR (target_scheme.status = 'active' AND old_scheme.status = 'active')
     )
    WHERE old_scheme.grade = 1
      AND LOWER(old_scheme.subject) = 'christian religious education'
      AND old_scheme.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Cannot rename Grade 1 CRE scheme because an active target-name scheme already exists.';
  END IF;
END $$;

UPDATE curriculum_sources
SET subject = 'Christian Religious Education Activities',
    updated_at = NOW()
WHERE grade = 1
  AND LOWER(subject) = 'christian religious education';

UPDATE curriculum_schemes
SET subject = 'Christian Religious Education Activities',
    title = regexp_replace(
      title,
      'Christian Religious Education',
      'Christian Religious Education Activities',
      'gi'
    ),
    updated_at = NOW()
WHERE grade = 1
  AND LOWER(subject) = 'christian religious education';

UPDATE curriculum_items
SET subject = 'Christian Religious Education Activities',
    updated_at = NOW()
WHERE grade = 1
  AND LOWER(subject) = 'christian religious education';

UPDATE curriculum_chunks
SET subject = 'Christian Religious Education Activities'
WHERE grade = 1
  AND LOWER(subject) = 'christian religious education';

UPDATE curriculum_approvals
SET subject = 'Christian Religious Education Activities',
    updated_at = NOW()
WHERE grade = 1
  AND LOWER(subject) = 'christian religious education';
