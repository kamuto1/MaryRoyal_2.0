# Backup and Recovery

The maintained procedure is [RESTORE.md](RESTORE.md). It documents PostgreSQL backup creation, integrity verification, isolated restore rehearsal, record-count checks, and production recovery precautions.

Restore rehearsal status: **not run in this pass**. Do not treat backup or recovery as verified until an isolated restore succeeds and record counts and financial totals match the source.
