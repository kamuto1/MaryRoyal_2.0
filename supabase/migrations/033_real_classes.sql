-- DEC-054: the school register covers PP1 through Grade 9.
-- Existing Grade 4-6 seed classes are kept; only missing register rows are added.
INSERT INTO classes (name, grade) VALUES
  ('PP1', 0),
  ('Grade 1', 1), ('Grade 2', 2), ('Grade 3', 3),
  ('Grade 7', 7), ('Grade 8', 8), ('Grade 9', 9)
ON CONFLICT (name) DO NOTHING;
