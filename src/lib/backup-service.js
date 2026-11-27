'use strict';

/** Private, durable database backups stored beside application uploads. */
const { authQuery } = require('../db/connection');
const fileStorage = require('./file-storage');

const STATE_KEY = 'backups/backup-state.json';
const FILE_PATTERN = /^mrs-backup-(\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}-\d{3})-(manual|daily|weekly)\.json$/;
const MAX_ENTRIES = 50;

function timestampFor(date) {
  return date.toISOString().replace(/[:.]/g, '-').replace('T', '-').replace('Z', '');
}

function timeFromFilename(filename) {
  const match = FILE_PATTERN.exec(String(filename || ''));
  return match
    ? `${match[1].replace(/-(\d{2})-(\d{2})-(\d{2})-(\d{3})$/, 'T$1:$2:$3.$4')}Z`
    : null;
}

function emptyState() {
  return { last_backup: null, last_manual: null, last_daily: null, last_weekly: null, entries: [] };
}

async function readBackupState() {
  try {
    const stored = await fileStorage.download(STATE_KEY);
    if (!stored) return emptyState();
    const parsed = JSON.parse(stored.buffer.toString('utf8'));
    return {
      last_backup: parsed.last_backup || null,
      last_manual: parsed.last_manual || null,
      last_daily: parsed.last_daily || null,
      last_weekly: parsed.last_weekly || null,
      entries: Array.isArray(parsed.entries) ? parsed.entries : []
    };
  } catch (_) {
    return emptyState();
  }
}

async function listBackups(limit = 5) {
  try {
    const state = await readBackupState();
    const byName = new Map(state.entries.map(entry => [entry.filename, entry]));
    const objects = await fileStorage.list('backups', MAX_ENTRIES);
    return objects.filter(object => FILE_PATTERN.test(object.name)).map(object => {
      const stored = byName.get(object.name) || {};
      const match = FILE_PATTERN.exec(object.name);
      return {
        filename: object.name,
        kind: match[2],
        createdAt: stored.createdAt || timeFromFilename(object.name) || object.created_at || null,
        sizeBytes: stored.sizeBytes ?? (Number.isFinite(Number(object.metadata?.size))
          ? Number(object.metadata.size)
          : null),
        tableCount: stored.tableCount ?? null,
        rowCount: stored.rowCount ?? null
      };
    }).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, Math.max(1, Number(limit) || 5));
  } catch (_) {
    return [];
  }
}

async function createBackup(options = {}) {
  const kind = ['manual', 'daily', 'weekly'].includes(options.kind) ? options.kind : 'manual';
  const createdAt = new Date().toISOString();
  const filename = `mrs-backup-${timestampFor(new Date(createdAt))}-${kind}.json`;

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
  const bytes = Buffer.from(JSON.stringify(payload));
  await fileStorage.upload(`backups/${filename}`, bytes, 'application/json');

  const metadata = {
    filename,
    kind,
    createdAt,
    sizeBytes: bytes.length,
    tableCount: Object.keys(tables).length,
    rowCount
  };
  const state = await readBackupState();
  state.entries = [metadata, ...state.entries].slice(0, MAX_ENTRIES);
  state.last_backup = createdAt;
  state[`last_${kind}`] = createdAt;
  await fileStorage.upload(STATE_KEY, Buffer.from(JSON.stringify(state)), 'application/json', { upsert: true });
  return metadata;
}

module.exports = { createBackup, listBackups, readBackupState };
