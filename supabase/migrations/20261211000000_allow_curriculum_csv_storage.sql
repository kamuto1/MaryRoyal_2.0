DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    EXECUTE $bucket$
      UPDATE storage.buckets
      SET allowed_mime_types = CASE
        WHEN 'text/csv' = ANY(COALESCE(allowed_mime_types, ARRAY[]::text[]))
          THEN allowed_mime_types
        ELSE array_append(COALESCE(allowed_mime_types, ARRAY[]::text[]), 'text/csv')
      END
      WHERE id = 'mrs-school-private'
    $bucket$;
  END IF;
END
$$;
