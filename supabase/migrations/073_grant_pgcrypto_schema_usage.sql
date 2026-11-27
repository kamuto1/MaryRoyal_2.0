-- Supabase installs pgcrypto in `extensions`. The RLS-bound application role
-- needs schema visibility for gen_salt()/crypt() during account creation.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA extensions TO mrs_app';
  END IF;
END
$$;
