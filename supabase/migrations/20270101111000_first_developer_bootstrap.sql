-- Create the first school account only when this database has no profiles.
-- The temporary password is accepted once, then the existing login flow
-- requires a new password before the developer account can continue.
INSERT INTO profiles (
  role,
  full_name,
  username,
  password_hash,
  status,
  must_change_password,
  profile_completed
)
SELECT
  'developer',
  'Developer Admin',
  'devadmin',
  crypt('password', gen_salt('bf')),
  'active',
  TRUE,
  TRUE
WHERE NOT EXISTS (SELECT 1 FROM profiles)
ON CONFLICT (username) DO NOTHING;
