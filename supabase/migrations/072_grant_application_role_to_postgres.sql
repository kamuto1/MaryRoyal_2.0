-- The server authenticates with the project's postgres role, then switches to
-- this least-privilege role for application queries so RLS policies apply.
GRANT mrs_app TO postgres;
