-- Four school sections with their own classes, learning areas and timetables.
ALTER TABLE classes
  ADD COLUMN IF NOT EXISTS section TEXT;

UPDATE classes
SET section = CASE
  WHEN grade = 0 THEN 'eye'
  WHEN grade BETWEEN 1 AND 3 THEN 'lower'
  WHEN grade BETWEEN 4 AND 6 THEN 'upper'
  WHEN grade BETWEEN 7 AND 9 THEN 'jss'
  ELSE section
END;

ALTER TABLE classes DROP CONSTRAINT IF EXISTS classes_section_check;
ALTER TABLE classes ADD CONSTRAINT classes_section_check
  CHECK (section IS NULL OR section IN ('eye','lower','upper','jss'));

-- The Eye Section is PG, PP1 and PP2.
INSERT INTO classes (name, grade, section) VALUES
  ('PG', 0, 'eye'), ('PP2', 0, 'eye')
ON CONFLICT (name) DO NOTHING;

-- A teacher's section is mandatory for newly created teacher accounts.
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS section TEXT;

ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_section_check;
ALTER TABLE profiles ADD CONSTRAINT profiles_section_check
  CHECK (section IS NULL OR section IN ('eye','lower','upper','jss'));

-- Backfill existing teachers from the section of a class they lead or teach.
UPDATE profiles p
SET section = (
  SELECT c.section FROM classes c
  WHERE c.class_teacher_id = p.id OR EXISTS (
    SELECT 1 FROM class_subjects cs WHERE cs.class_id = c.id AND cs.teacher_id = p.id
  )
  ORDER BY c.grade LIMIT 1
)
WHERE p.role IN ('teacher','senior_teacher') AND p.section IS NULL;

-- Every learning area taught anywhere from PP1 to Grade 9.
INSERT INTO subjects (name) VALUES
  ('Literacy'), ('Numeracy'), ('Creative Activities'), ('Environmental Activities'),
  ('Religious Education'), ('Physical Education'), ('Play and Rest'),
  ('Integrated Science'), ('Creative Arts'), ('Agriculture and Nutrition'),
  ('Pre-Technical Studies'), ('Computer Studies')
ON CONFLICT (name) DO NOTHING;
