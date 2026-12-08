-- Mary Royal School: read-only database storage audit
-- Run in the Supabase SQL Editor against the intended production project.
-- These queries do not change persistent data. The large-column section uses
-- query_to_xml() to execute catalog-generated SELECTs; it returns sizes only,
-- never the stored values. That section can scan text/json columns, so run it
-- during a quiet period if the database is busy.

-- 1. Database sizes (the Supabase quota is based on the database size).
SELECT datname AS database_name,
       pg_size_pretty(pg_database_size(datname)) AS database_size,
       pg_database_size(datname) AS database_bytes
FROM pg_database
WHERE datallowconn
ORDER BY pg_database_size(datname) DESC;

-- 2. Public table, TOAST, and index sizes, largest first.
SELECT schemaname,
       relname AS table_name,
       pg_size_pretty(pg_relation_size(relid)) AS main_table_size,
       pg_size_pretty(pg_indexes_size(relid)) AS indexes_size,
       pg_size_pretty(pg_total_relation_size(relid) - pg_relation_size(relid)
                      - pg_indexes_size(relid)) AS toast_and_other_size,
       pg_size_pretty(pg_total_relation_size(relid)) AS total_size,
       pg_total_relation_size(relid) AS total_bytes,
       n_live_tup AS estimated_live_rows,
       n_dead_tup AS estimated_dead_rows,
       last_vacuum,
       last_autovacuum,
       last_analyze,
       last_autoanalyze
FROM pg_stat_user_tables
ORDER BY pg_total_relation_size(relid) DESC;

-- 3. Dead tuples: estimates only. A large count does not by itself prove
-- reclaimable disk space; compare it with table size and vacuum history.
SELECT schemaname,
       relname AS table_name,
       n_live_tup AS estimated_live_rows,
       n_dead_tup AS estimated_dead_rows,
       CASE WHEN n_live_tup + n_dead_tup = 0 THEN 0
            ELSE round(100.0 * n_dead_tup / (n_live_tup + n_dead_tup), 2)
       END AS estimated_dead_row_percent,
       pg_size_pretty(pg_total_relation_size(relid)) AS total_size,
       last_autovacuum,
       last_autoanalyze
FROM pg_stat_user_tables
ORDER BY n_dead_tup DESC, pg_total_relation_size(relid) DESC;

-- 4. Index definitions and usage. idx_scan = 0 is a lead for investigation,
-- not permission to drop an index: statistics may have reset, and rarely used
-- indexes may protect constraints or important infrequent workflows.
SELECT schemaname,
       relname AS table_name,
       indexrelname AS index_name,
       idx_scan,
       idx_tup_read,
       idx_tup_fetch,
       pg_size_pretty(pg_relation_size(indexrelid)) AS index_size,
       pg_get_indexdef(indexrelid) AS index_definition
FROM pg_stat_user_indexes
ORDER BY pg_relation_size(indexrelid) DESC;

-- 5. Determine how long the index counters have been accumulating.
SELECT datname AS database_name, stats_reset
FROM pg_stat_database
WHERE datname = current_database();

-- 6. Likely exact/overlapping index definitions for manual review. This only
-- presents definitions on the same table; it does not assert redundancy.
SELECT table_schema,
       table_name,
       array_agg(index_name ORDER BY index_name) AS indexes,
       index_definition
FROM (
  SELECT ns.nspname AS table_schema,
         tbl.relname AS table_name,
         idx.relname AS index_name,
         pg_get_indexdef(idx.oid) AS index_definition
  FROM pg_index i
  JOIN pg_class idx ON idx.oid = i.indexrelid
  JOIN pg_class tbl ON tbl.oid = i.indrelid
  JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
  WHERE ns.nspname = 'public'
) definitions
GROUP BY table_schema, table_name, index_definition
HAVING count(*) > 1
ORDER BY table_name;

-- 7. Average payload-size scan for public TEXT/JSON/JSONB/BYTEA columns.
-- This dynamically runs read-only AVG(pg_column_size(column)) queries and
-- reports no content. It scans the source table once per eligible column.
WITH candidate_columns AS (
  SELECT ns.nspname AS schema_name,
         tbl.relname AS table_name,
         att.attname AS column_name
  FROM pg_attribute att
  JOIN pg_class tbl ON tbl.oid = att.attrelid
  JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
  JOIN pg_type typ ON typ.oid = att.atttypid
  WHERE ns.nspname = 'public'
    AND tbl.relkind IN ('r', 'p')
    AND att.attnum > 0
    AND NOT att.attisdropped
    AND att.attgenerated = ''
    AND typ.typname IN ('text', 'varchar', 'bpchar', 'json', 'jsonb', 'bytea')
), measured AS (
  SELECT schema_name,
         table_name,
         column_name,
         query_to_xml(
           format(
             'SELECT avg(pg_column_size(%1$I)) AS avg_bytes, count(%1$I) AS non_null_rows FROM %2$I.%3$I',
             column_name, schema_name, table_name
           ),
           false,
           true,
           ''
         ) AS stats_xml
  FROM candidate_columns
), decoded AS (
  SELECT schema_name,
         table_name,
         column_name,
         NULLIF((xpath('/table/row/avg_bytes/text()', stats_xml))[1]::text, '')::numeric AS average_bytes,
         NULLIF((xpath('/table/row/non_null_rows/text()', stats_xml))[1]::text, '')::bigint AS non_null_rows
  FROM measured
)
SELECT schema_name,
       table_name,
       column_name,
       round(average_bytes, 1) AS average_bytes,
       non_null_rows,
       pg_size_pretty(round(average_bytes * non_null_rows)::bigint) AS estimated_total_payload
FROM decoded
WHERE non_null_rows > 0
ORDER BY average_bytes * non_null_rows DESC NULLS LAST;

-- 8. Current curriculum/storage-heavy column inventory (metadata only).
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND data_type IN ('text', 'json', 'jsonb', 'bytea', 'character varying')
ORDER BY table_name, ordinal_position;

-- 9. Source-text payload by curriculum source type. This is especially useful
-- for checking whether imported CSV item rows duplicate lesson-level text.
-- It reports sizes and counts only; it does not return source text.
SELECT COALESCE(source.source_type, '(no linked source)') AS source_type,
       count(*) AS item_rows,
       count(item.source_text) AS rows_with_source_text,
       pg_size_pretty(COALESCE(sum(pg_column_size(item.source_text)), 0)::bigint) AS source_text_payload,
       round(avg(pg_column_size(item.source_text))) AS average_source_text_bytes
FROM public.curriculum_items item
LEFT JOIN public.curriculum_sources source ON source.id = item.source_id
GROUP BY source.source_type
ORDER BY sum(pg_column_size(item.source_text)) DESC NULLS LAST;

-- 10. Exact duplicate curriculum item source text that also exists in a
-- lesson linked through the same source. This is a candidate only: verify
-- that curriculum_items.source_text has no consumer before considering a
-- cleanup. The query returns counts and byte estimates, never source text.
SELECT count(*) AS item_rows_with_source_text,
       count(*) FILTER (WHERE EXISTS (
         SELECT 1
         FROM public.curriculum_schemes scheme
         JOIN public.curriculum_lessons lesson ON lesson.scheme_id = scheme.id
         WHERE scheme.source_id = item.source_id
           AND lesson.source_text = item.source_text
       )) AS exact_copy_also_in_linked_lessons,
       COALESCE(sum(pg_column_size(item.source_text)) FILTER (WHERE EXISTS (
         SELECT 1
         FROM public.curriculum_schemes scheme
         JOIN public.curriculum_lessons lesson ON lesson.scheme_id = scheme.id
         WHERE scheme.source_id = item.source_id
           AND lesson.source_text = item.source_text
       )), 0) AS exact_copy_payload_bytes
FROM public.curriculum_items item
WHERE item.source_text IS NOT NULL;
