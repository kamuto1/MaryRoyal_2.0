# Backup and Recovery Guide

## Status

This guide documents a safe PostgreSQL recovery process. A restore rehearsal was not run in this pass. Do not describe backups as verified until a restore has succeeded in an isolated target and record counts have been checked.

## Create a backup

Run from a secured administration host with `DATABASE_URL` and `BACKUP_DIR` provided through a secret store or protected environment. Never put credentials directly in shell history or this document.

```sh
mkdir -p "$BACKUP_DIR"
backup_file="$BACKUP_DIR/mrs_$(date +%Y%m%d_%H%M%S).dump"
pg_dump --format=custom --no-owner --no-privileges "$DATABASE_URL" --file "$backup_file"
pg_restore --list "$backup_file" >/dev/null
sha256sum "$backup_file" > "$backup_file.sha256"
```

Encrypt backups at rest and copy them to an access-controlled, geographically separate destination. Set and test a retention policy. Keep backup access separate from application credentials.

## Restore rehearsal

Restore into a newly created disposable database. Confirm the target name and connection string before running any restore command. Never point this rehearsal at production or a database containing records to preserve.

```sh
createdb mrs_restore_rehearsal
restore_url='postgresql://localhost/mrs_restore_rehearsal'
pg_restore --no-owner --no-privileges --dbname "$restore_url" "$backup_file"
```

Run `npm run db:migrate` only after confirming it points at the rehearsal database. Compare counts for profiles, learners, classes, payments, receipts, attendance registers, and the migration ledger with the backup source. Log in using a non-production test account and inspect one receipt and one academic record. Remove the rehearsal database only after verifying its resolved name and that the rehearsal is complete.

## Production recovery

Production recovery is an incident procedure, not a routine developer command. Pause writes, take a current snapshot, identify the incident recovery point, get an explicitly approved target and plan, and restore to a separate database first. Validate record counts, financial totals, migrations, and access controls before switching application traffic. Keep the original database unchanged until the recovered service is accepted.
