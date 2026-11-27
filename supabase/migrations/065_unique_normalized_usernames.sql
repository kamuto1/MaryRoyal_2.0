CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_normalized_unique
  ON profiles (LOWER(BTRIM(username)));
