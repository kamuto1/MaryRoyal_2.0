'use strict';

/**
 * Local database backup service.
 *
 * Creates a self-contained JSON dump of the public schema in `objects/` at the
 * project root. The files are written with owner-only permissions and are never
 * served by the web application: only file metadata (name, kind, time, size)
 * is returned to callers, so the Developer dashboard cannot expose secrets.
 *
 * No third-party scheduler or dump tool is required — the scheduled script in
 * `scripts/backup_weekly.js` calls `createBackup()` directly.
 */
const fs = require('fs');
const path = require('path');
const { authQuery } = require('../db/connection');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const BACKUP_DIR = path.join(PROJECT_ROOT, 'objects');
const STATE_FILE = path.join(BACKUP_DIR, 'backup-state.json');
const FILE_PATTERN = /^mrs-backup-(\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}-\d{3})-(manual|daily|weekly)\.json$/;
const MAX_ENTRIES = 50;

function ensureBackupDir() {
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  // Generated backups are runtime data, not source. Keep them out of git even
  // when the repository root has no .gitignore entry for this folder.
  const ignoreFile = path.join(BACKUP_DIR, '.gitignore');
  if (!fs.existsSync(ignoreFile)) {
    fs.writeFileSync(ignoreFile, '*\n!.gitignore\n', { mode: 0o600 });
  }
}

function timestampFor(date) {
  return date.toISOString().replace(/[:.]/g, '-').replace('T', '-').replace('Z', '');
}

function timeFromFilename(filename) {
  const match = FILE_PATTERN.exec(String(filename || ''));
  if (!match) return null;
  return `${match[1].replace(/-(\d{2})-(\d{2})-(\d{2})-(\d{3})$/, 'T$1:$2:$3.$4')}Z`;
}

/** Read the small metadata ledger. Missing/corrupt files are treated as empty. */
function readBackupState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return {
      last_backup: parsed.last_backup || null,
      last_manual: parsed.last_manual || null,
      last_daily: parsed.last_daily || null,
      last_weekly: parsed.last_weekly || null,
      entries: Array.isArray(parsed.entries) ? parsed.entries : []
    };
  } catch (_) {
    return { last_backup: null, last_manual: null, last_daily: null, last_weekly: null, entries: [] };
  }
}

/** List backup files by metadata only — no file contents are ever read. */
function listBackups(limit = 5) {
  try {
    const state = readBackupState();
    const byName = new Map(state.entries.map(entry => [entry.filename, entry]));
    const files = fs.readdirSync(BACKUP_DIR).filter(name => FILE_PATTERN.test(name));
    return files.map(filename => {
      const match = FILE_PATTERN.exec(filename);
      const stored = byName.get(filename) || {};
      let sizeBytes = stored.sizeBytes;
      if (sizeBytes == null) {
        try { sizeBytes = fs.statSync(path.join(BACKUP_DIR, filename)).size; } catch (_) { sizeBytes = null; }
      }
      return {
        filename,
        kind: match[2],
        createdAt: stored.createdAt || timeFromFilename(filename) || null,
        sizeBytes: sizeBytes ?? null,
        tableCount: stored.tableCount ?? null,
        rowCount: stored.rowCount ?? null
      };
    }).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, Math.max(1, Number(limit) || 5));
  } catch (_) {
    return [];
  }
}

/**
 * Dump every base table in the public schema into one timestamped JSON file.
 * Uses the raw pool (not the RLS-scoped application role) so the dump is
 * complete; nothing from the dump is exposed through a route or view.
 *
 * @param {{kind?: 'manual'|'daily'|'weekly'}} options
 * @returns {Promise<{filename:string,kind:string,createdAt:string,sizeBytes:number,tableCount:number,rowCount:number}>}
 */
async function createBackup(options = {}) {
  const kind = ['manual', 'daily', 'weekly'].includes(options.kind) ? options.kind : 'manual';
  const now = new Date();
  const createdAt = now.toISOString();
  const filename = `mrs-backup-${timestampFor(now)}-${kind}.json`;

  const tablesResult = await authQuery(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name`
  );

  const tables = {};
  let rowCount = 0;
  for (const row of tablesResult.rows) {
    const name = String(row.table_name);
    const identifier = `"${name.replace(/"/g, '""')}"`;
    const rows = (await authQuery(`SELECT * FROM ${identifier}`)).rows;
    tables[name] = rows;
    rowCount += rows.length;
  }

  const payload = {
    application: 'mrs-school-system',
    created_at: createdAt,
    kind,
    note: 'Full public-schema JSON dump. Restore with a database administrator account.',
    tables
  };

  ensureBackupDir();
  const filePath = path.join(BACKUP_DIR, filename);
  fs.writeFileSync(filePath, JSON.stringify(payload), { mode: 0o600 });

  const metadata = {
    filename,
    kind,
    createdAt,
    sizeBytes: fs.statSync(filePath).size,
    tableCount: Object.keys(tables).length,
    rowCount
  };

  const state = readBackupState();
  state.entries = [metadata, ...state.entries].slice(0, MAX_ENTRIES);
  state.last_backup = createdAt;
  state[`last_${kind}`] = createdAt;
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });

  return metadata;
}

module.exports = { BACKUP_DIR, createBackup, listBackups, readBackupState };
