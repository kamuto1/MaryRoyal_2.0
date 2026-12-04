-- Keep the private learning-resource bucket provisioned on Supabase projects.
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    EXECUTE $bucket$
      INSERT INTO storage.buckets
        (id, name, public, file_size_limit, allowed_mime_types)
      VALUES
        ('mrs-school-private', 'mrs-school-private', FALSE, 8388608,
         ARRAY[
           'application/pdf',
           'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
           'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
           'image/jpeg',
           'image/png',
           'image/webp'
         ])
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        public = FALSE,
        file_size_limit = EXCLUDED.file_size_limit,
        allowed_mime_types = EXCLUDED.allowed_mime_types
    $bucket$;
  END IF;
END
$$;
