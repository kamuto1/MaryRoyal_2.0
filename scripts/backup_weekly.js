#!/usr/bin/env node
'use strict';

/**
 * Scheduled local database backup runner (no npm dependencies required).
 *
 * Usage:
 *   node scripts/backup_weekly.js            # weekly backup
 *   node scripts/backup_weekly.js --daily    # daily backup
 *
 * Backups and a small metadata ledger are written to `objects/` at the project
 * root. Only metadata is printed — never connection strings or backup contents.
 *
 * Scheduling examples (adjust paths to this checkout):
 *
 *   Linux/macOS cron (daily 02:00, weekly Sunday 03:00):
 *     0 2 * * *  cd /path/to/mrs && /usr/bin/node scripts/backup_weekly.js --daily >> objects/backup-cron.log 2>&1
 *     0 3 * * 0  cd /path/to/mrs && /usr/bin/node scripts/backup_weekly.js >> objects/backup-cron.log 2>&1
 *
 *   Windows Task Scheduler: create a task whose action is
 *     Program:  C:\Program Files\nodejs\node.exe
 *     Arguments: D:\mrs\scripts\backup_weekly.js --daily
 *     Start in:  D:\mrs
 *   and a second weekly task without `--daily`.
 *
 * Exit code 0 means the backup file was written; exit code 1 means it failed.
 */
require('dotenv').config({ path: '.env.local' });

const { createBackup } = require('../src/lib/backup-service');

async function main() {
  const daily = process.argv.includes('--daily');
  const kind = daily ? 'daily' : 'weekly';
  const result = await createBackup({ kind });
  console.log(`[${result.createdAt}] ${kind} backup written: objects/${result.filename}` +
    ` (${result.tableCount} tables, ${result.rowCount} rows, ${result.sizeBytes} bytes)`);
}

main().catch(error => {
  console.error(`Backup failed: ${error.message}`);
  process.exit(1);
});
