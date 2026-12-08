-- Mary Royal School: guarded cleanup and space-reclamation templates
-- Nothing destructive in this file runs by default. Review the audit output,
-- verify backups and retention requirements, and edit/uncomment only a
-- specifically approved operation. Never use this file to delete student,
-- staff, class, attendance, exam/marks, fee, or payment records.

-- -------------------------------------------------------------------------
-- A. Candidate index cleanup (examples only; no index is pre-approved here).
-- Before dropping any index:
--   * review scripts/db-storage-audit.sql output and pg_stat_database.stats_reset;
--   * inspect constraints, application queries, infrequent workflows and plans;
--   * confirm the exact index is not a primary/unique/constraint index;
--   * deploy during a quiet window and verify query plans and app workflows.
-- Prefer DROP INDEX CONCURRENTLY outside a transaction for a confirmed
-- non-constraint index. Replace the placeholder with a verified index name.
-- DROP INDEX CONCURRENTLY IF EXISTS public.replace_with_confirmed_index_name;

-- -------------------------------------------------------------------------
-- B. Transient-data templates (all commented out; retain required history).
-- Expired sessions are already pruned by connect-pg-simple in this app.
-- Do not add another session cleanup unless monitoring shows it has stopped.
-- DELETE FROM public."session" WHERE expire < now();

-- Read notifications older than the chosen retention window are candidates
-- only after the school approves retention and confirms no workflow relies on
-- them. Unread notifications are deliberately excluded by this example.
-- DELETE FROM public.user_notifications
-- WHERE is_read IS TRUE
--   AND created_at < now() - interval '180 days';

-- KICD processing details may support troubleshooting and review. Do not
-- delete them until the linked source is past its approved retention window
-- and its audit/review requirements are understood.
-- DELETE FROM public.kicd_processing_log
-- WHERE created_at < now() - interval '365 days';

-- Audit rows can contain before/after snapshots. Archive only under an
-- approved records policy; do not delete audit_log rows by default.
-- Example archive/delete templates intentionally omitted until a durable
-- archive destination and retention period are chosen.

-- Candidate curriculum payload cleanup (review only; do not run automatically).
-- Production audit found some curriculum_items.source_text values exactly
-- matching a lesson source_text linked to the same source_id. Application code
-- currently has no reads of curriculum_items.source_text. Before any cleanup:
--   1. Re-run section 10 of db-storage-audit.sql and preserve its output.
--   2. Export the exact candidate rows (id, source_id, source_text) to a
--      verified backup outside this database.
--   3. Confirm curriculum_lessons and source documents remain available and
--      the school approves removing this redundant copy.
-- This changes no student, staff, attendance, exam/marks, fee, or payment rows.
-- It may create dead tuples; normal VACUUM makes space reusable but does not
-- necessarily reduce Supabase's reported database size. A table rewrite has
-- locking and temporary-space costs; schedule separately if required.
-- UPDATE public.curriculum_items AS item
-- SET source_text = NULL
-- WHERE item.source_text IS NOT NULL
--   AND EXISTS (
--     SELECT 1
--     FROM public.curriculum_schemes AS scheme
--     JOIN public.curriculum_lessons AS lesson ON lesson.scheme_id = scheme.id
--     WHERE scheme.source_id = item.source_id
--       AND lesson.source_text = item.source_text
--   );

-- -------------------------------------------------------------------------
-- C. Space reclamation after an approved deletion.
-- VACUUM (VERBOSE, ANALYZE) makes dead-row space reusable and refreshes
-- planner statistics. It usually does not shrink the relation file on disk.
-- VACUUM (VERBOSE, ANALYZE) public.replace_with_confirmed_table_name;

-- VACUUM FULL rewrites the relation, takes an ACCESS EXCLUSIVE lock, and needs
-- temporary free disk space. Use only with a maintenance window and a verified
-- backup. It is intentionally commented out.
-- VACUUM FULL VERBOSE public.replace_with_confirmed_table_name;
