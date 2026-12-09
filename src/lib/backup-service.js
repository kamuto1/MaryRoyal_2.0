'use strict';

const { createHash } = require('node:crypto');
const { gzipSync, gunzipSync } = require('node:zlib');
const { pool } = require('../db/connection');
const fileStorage = require('./file-storage');

const STATE_KEY = 'backups/backup-state.json';
const FILE_PATTERN = /^mrs-backup-(\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}-\d{3})-(manual|daily|weekly)\.json$/;
const MAX_ENTRIES = 50;
const MAX_PART_BYTES = 6 * 1024 * 1024;
const MAX_BACKUP_BYTES = 256 * 1024 * 1024;
const EXCLUDED_TABLES = new Set(['_migrations', 'session']);

function quoteIdentifier(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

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

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function partName(filename, index) {
  return `${filename}.part-${String(index + 1).padStart(4, '0')}`;
}

async function readSchemaState(client) {
  const tablesResult = await client.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name`
  );
  const columnsResult = await client.query(
    `SELECT table_name, column_name, ordinal_position, data_type, udt_name,
            is_nullable, column_default, is_identity, is_generated
     FROM information_schema.columns
     WHERE table_schema = 'public'
     ORDER BY table_name, ordinal_position`
  );
  const constraintsResult = await client.query(
    `SELECT child.relname AS child_table, parent.relname AS parent_table,
            constraint_row.conname, constraint_row.contype::text AS constraint_type,
            constraint_row.condeferrable, constraint_row.condeferred,
            pg_get_constraintdef(constraint_row.oid) AS definition
     FROM pg_constraint constraint_row
     JOIN pg_class child ON child.oid = constraint_row.conrelid
     JOIN pg_namespace child_schema ON child_schema.oid = child.relnamespace
     LEFT JOIN pg_class parent ON parent.oid = constraint_row.confrelid
     LEFT JOIN pg_namespace parent_schema ON parent_schema.oid = parent.relnamespace
     WHERE child_schema.nspname = 'public'
       AND (parent_schema.nspname = 'public' OR constraint_row.confrelid = 0)
     ORDER BY child.relname, constraint_row.conname`
  );
  const tables = tablesResult.rows.map(row => row.table_name);
  const columns = columnsResult.rows;
  const constraints = constraintsResult.rows;
  const foreignKeys = constraints
    .filter(constraint => constraint.constraint_type === 'f' && constraint.parent_table)
    .map(({ child_table, parent_table }) => ({ child_table, parent_table }));
  const schemaHash = hash(JSON.stringify({ tables, columns, constraints }));
  return { tables, columns, constraints, foreignKeys, schemaHash };
}

function serializeRow(row) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [
    key,
    Buffer.isBuffer(value)
      ? { __mrs_backup_type: 'bytea', value: value.toString('base64') }
      : value
  ]));
}

async function readBackupState(storage = fileStorage) {
  const stored = await storage.download(STATE_KEY);
  if (!stored) return emptyState();

  let parsed;
  try {
    parsed = JSON.parse(stored.buffer.toString('utf8'));
  } catch (error) {
    throw new Error(`The database backup index is unreadable: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || (parsed.entries != null && !Array.isArray(parsed.entries))) {
    throw new Error('The database backup index has an invalid format.');
  }
  return {
    last_backup: parsed.last_backup || null,
    last_manual: parsed.last_manual || null,
    last_daily: parsed.last_daily || null,
    last_weekly: parsed.last_weekly || null,
    entries: parsed.entries || []
  };
}

async function listBackups(limit = 5, storage = fileStorage) {
  const state = await readBackupState(storage);
  const byName = new Map(state.entries.map(entry => [entry.filename, entry]));
  const objects = await storage.list('backups', 1000);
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
}

async function createBackup(options = {}, databasePool = pool, storage = fileStorage) {
  const kind = ['manual', 'daily', 'weekly'].includes(options.kind) ? options.kind : 'manual';
  const createdAt = new Date().toISOString();
  const filename = `mrs-backup-${timestampFor(new Date(createdAt))}-${kind}.json`;
  const client = await databasePool.connect();
  let snapshotOpen = false;
  let clientReleased = false;
  let payload;

  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    snapshotOpen = true;
    const schema = await readSchemaState(client);
    const tables = {};
    let rowCount = 0;
    for (const tableName of schema.tables.filter(name => !EXCLUDED_TABLES.has(name))) {
      const rows = await client.query(`SELECT * FROM public.${quoteIdentifier(tableName)}`);
      tables[tableName] = rows.rows.map(serializeRow);
      rowCount += rows.rowCount;
    }
    payload = {
      application: 'mrs-school-system',
      created_at: createdAt,
      kind,
      schema_hash: schema.schemaHash,
      tables
    };
    await client.query('COMMIT');
    snapshotOpen = false;
    client.release();
    clientReleased = true;

    const bytes = Buffer.from(JSON.stringify(payload));
    const compressed = gzipSync(bytes);
    if (compressed.length > MAX_BACKUP_BYTES) {
      throw new Error('The compressed backup exceeds the 256 MB storage safety limit.');
    }

    const parts = [];
    for (let offset = 0; offset < compressed.length; offset += MAX_PART_BYTES) {
      parts.push(compressed.subarray(offset, Math.min(offset + MAX_PART_BYTES, compressed.length)));
    }

    const uploadedParts = [];
    try {
      for (let index = 0; index < parts.length; index++) {
        const key = `backups/${partName(filename, index)}`;
        await storage.upload(key, parts[index], 'application/octet-stream');
        uploadedParts.push(key);
      }

      const metadata = {
        filename,
        kind,
        createdAt,
        sizeBytes: bytes.length,
        compressedSizeBytes: compressed.length,
        tableCount: Object.keys(tables).length,
        rowCount
      };
      const manifest = {
        application: 'mrs-school-system',
        format: 'mrs-json-gzip-chunks-v1',
        ...metadata,
        partCount: parts.length,
        sha256: hash(compressed),
        schemaHash: payload.schema_hash
      };
      await storage.upload(
        `backups/${filename}`,
        Buffer.from(JSON.stringify(manifest)),
        'application/json'
      );

      const state = await readBackupState(storage);
      state.entries = [metadata, ...state.entries.filter(entry => entry.filename !== filename)].slice(0, MAX_ENTRIES);
      state.last_backup = createdAt;
      state[`last_${kind}`] = createdAt;
      await storage.upload(STATE_KEY, Buffer.from(JSON.stringify(state)), 'application/json', { upsert: true });
      return metadata;
    } catch (error) {
      for (const key of uploadedParts) {
        try {
          await storage.remove(key);
        } catch (cleanupError) {
          console.error('Failed to clean up an incomplete database backup part:', cleanupError.message);
        }
      }
      try {
        await storage.remove(`backups/${filename}`);
      } catch (cleanupError) {
        console.error('Failed to clean up an incomplete database backup manifest:', cleanupError.message);
      }
      throw error;
    }
  } catch (error) {
    if (snapshotOpen) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('Database backup snapshot rollback failed:', rollbackError.message);
      }
    }
    throw error;
  } finally {
    if (!clientReleased) client.release();
  }
}

function validateBackupPayload(payload) {
  if (!payload || payload.application !== 'mrs-school-system'
      || !payload.tables || typeof payload.tables !== 'object' || Array.isArray(payload.tables)) {
    throw new Error('The selected file is not a valid Mary Royal database backup.');
  }
}

async function readBackup(filename, storage = fileStorage) {
  if (!FILE_PATTERN.test(String(filename || ''))) throw new Error('The selected backup name is invalid.');
  const stored = await storage.download(`backups/${filename}`);
  if (!stored) throw new Error('The selected backup no longer exists in storage.');

  let manifest;
  try {
    manifest = JSON.parse(stored.buffer.toString('utf8'));
  } catch (error) {
    throw new Error(`The selected backup manifest is unreadable: ${error.message}`);
  }

  if (manifest?.format !== 'mrs-json-gzip-chunks-v1') {
    validateBackupPayload(manifest);
    return { payload: manifest, manifest: null };
  }
  if (manifest.application !== 'mrs-school-system'
      || !Number.isInteger(manifest.partCount) || manifest.partCount < 1
      || manifest.partCount > 1000 || !/^[a-f0-9]{64}$/i.test(manifest.sha256 || '')) {
    throw new Error('The selected backup manifest is invalid.');
  }

  const parts = [];
  for (let index = 0; index < manifest.partCount; index++) {
    const part = await storage.download(`backups/${partName(filename, index)}`);
    if (!part) throw new Error(`Backup part ${index + 1} is missing; the live database was not changed.`);
    parts.push(part.buffer);
  }
  const compressed = Buffer.concat(parts);
  if (compressed.length > MAX_BACKUP_BYTES || hash(compressed) !== manifest.sha256) {
    throw new Error('The backup data failed its integrity check; the live database was not changed.');
  }

  let payload;
  try {
    payload = JSON.parse(gunzipSync(compressed).toString('utf8'));
  } catch (error) {
    throw new Error(`The selected backup data is unreadable: ${error.message}`);
  }
  validateBackupPayload(payload);
  return { payload, manifest };
}

function orderTables(tableNames, foreignKeys) {
  const remaining = new Map(tableNames.map(name => [name, new Set()]));
  for (const { child_table: child, parent_table: parent } of foreignKeys) {
    if (child !== parent && remaining.has(child) && remaining.has(parent)) remaining.get(child).add(parent);
  }

  const ordered = [];
  while (remaining.size) {
    const ready = [...remaining]
      .filter(([, parents]) => [...parents].every(parent => !remaining.has(parent)))
      .map(([name]) => name);
    if (!ready.length) throw new Error('This database schema contains circular references and cannot be safely restored.');
    for (const name of ready) {
      ordered.push(name);
      remaining.delete(name);
    }
  }
  return ordered;
}

function validateTableData(payload, schema) {
  const currentTables = schema.tables.filter(name => !EXCLUDED_TABLES.has(name)).sort();
  const backupTables = Object.keys(payload.tables)
    .filter(name => !EXCLUDED_TABLES.has(name))
    .sort();
  const allCurrentTables = new Set(schema.tables);
  if (Object.keys(payload.tables).some(name => !allCurrentTables.has(name))
      || JSON.stringify(currentTables) !== JSON.stringify(backupTables)) {
    throw new Error('The backup and live database do not have matching tables. The live database was not changed.');
  }

  const columnsByTable = new Map();
  for (const column of schema.columns) {
    const columns = columnsByTable.get(column.table_name) || new Map();
    columns.set(column.column_name, column);
    columnsByTable.set(column.table_name, columns);
  }
  for (const tableName of currentTables) {
    const rows = payload.tables[tableName];
    if (!Array.isArray(rows)) throw new Error(`Backup table ${tableName} has an invalid row list.`);
    const columns = columnsByTable.get(tableName) || new Map();
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new Error(`Backup table ${tableName} contains an invalid row.`);
      }
      for (const key of Object.keys(row)) {
        if (!columns.has(key)) {
          throw new Error(`Backup table ${tableName} contains an unknown column. The live database was not changed.`);
        }
      }
      if (!payload.schema_hash) {
        for (const column of columns.values()) {
          if (column.is_generated === 'ALWAYS' || Object.prototype.hasOwnProperty.call(row, column.column_name)) continue;
          if (column.is_nullable === 'NO' && !column.column_default && column.is_identity !== 'YES') {
            throw new Error(`The backup is missing required column ${tableName}.${column.column_name}. The live database was not changed.`);
          }
        }
      }
    }
  }
}

function restoreRow(row, columns) {
  const restored = {};
  for (const [name, value] of Object.entries(row)) {
    if (columns.get(name)?.udt_name === 'bytea' && value?.__mrs_backup_type === 'bytea') {
      restored[name] = `\\x${Buffer.from(value.value, 'base64').toString('hex')}`;
    } else if (columns.get(name)?.udt_name === 'bytea'
        && value?.type === 'Buffer' && Array.isArray(value.data)) {
      restored[name] = `\\x${Buffer.from(value.data).toString('hex')}`;
    } else {
      restored[name] = value;
    }
  }
  return restored;
}

async function restoreBackup(filename, databasePool = pool, storage = fileStorage) {
  const { payload, manifest } = await readBackup(filename, storage);
  const client = await databasePool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [482, 710]);
    const schema = await readSchemaState(client);
    if (payload.schema_hash && payload.schema_hash !== schema.schemaHash) {
      throw new Error('The backup was created with a different schema version. The live database was not changed.');
    }
    validateTableData(payload, schema);

    const tableNames = schema.tables.filter(name => !EXCLUDED_TABLES.has(name));
    const orderedTables = orderTables(tableNames, schema.foreignKeys);
    const qualifiedTables = tableNames.map(name => `public.${quoteIdentifier(name)}`);
    await client.query(`TRUNCATE TABLE ${qualifiedTables.join(', ')} RESTART IDENTITY`);

    const columnsByTable = new Map();
    for (const column of schema.columns) {
      const columns = columnsByTable.get(column.table_name) || new Map();
      columns.set(column.column_name, column);
      columnsByTable.set(column.table_name, columns);
    }

    for (const tableName of orderedTables) {
      const rows = payload.tables[tableName];
      if (!rows.length) continue;
      const columns = [...(columnsByTable.get(tableName) || new Map()).values()]
        .filter(column => column.is_generated !== 'ALWAYS')
        .sort((left, right) => left.ordinal_position - right.ordinal_position);
      if (!columns.length) continue;
      const quotedColumns = columns.map(column => quoteIdentifier(column.column_name));
      const selection = columns.map(column => `backup_row.${quoteIdentifier(column.column_name)}`).join(', ');
      const relation = `public.${quoteIdentifier(tableName)}`;
      const insert = `INSERT INTO ${relation} (${quotedColumns.join(', ')}) OVERRIDING SYSTEM VALUE
        SELECT ${selection} FROM json_populate_recordset(NULL::${relation}, $1::json) AS backup_row`;
      await client.query(insert, [JSON.stringify(rows.map(row => restoreRow(row, columnsByTable.get(tableName) || new Map())))]);
    }

    for (const column of schema.columns) {
      if (column.is_identity !== 'YES' && !String(column.column_default || '').includes('nextval(')) continue;
      const relation = `public.${quoteIdentifier(column.table_name)}`;
      const sequence = await client.query(
        `SELECT pg_get_serial_sequence($1, $2) AS sequence`,
        [`public.${column.table_name}`, column.column_name]
      );
      if (!sequence.rows[0]?.sequence) continue;
      await client.query(
        `SELECT setval($1::regclass, COALESCE(MAX(${quoteIdentifier(column.column_name)}), 1),
                       MAX(${quoteIdentifier(column.column_name)}) IS NOT NULL)
         FROM ${relation}`,
        [sequence.rows[0].sequence]
      );
    }
    await client.query('COMMIT');
    return {
      filename,
      tableCount: Object.keys(payload.tables).filter(name => !EXCLUDED_TABLES.has(name)).length,
      rowCount: Object.values(payload.tables)
        .filter(Array.isArray)
        .reduce((total, rows) => total + rows.length, 0),
      createdAt: payload.created_at || manifest?.createdAt || timeFromFilename(filename)
    };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      console.error('Database restore rollback failed:', rollbackError.message);
    }
    throw error;
  } finally {
    client.release();
  }
}

function createBackupService({ databasePool = pool, storage = fileStorage } = {}) {
  return {
    createBackup: options => createBackup(options, databasePool, storage),
    listBackups: limit => listBackups(limit, storage),
    readBackup: filename => readBackup(filename, storage),
    readBackupState: () => readBackupState(storage),
    restoreBackup: filename => restoreBackup(filename, databasePool, storage)
  };
}

module.exports = { ...createBackupService(), createBackupService };
