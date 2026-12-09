import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import backupService from '../../src/lib/backup-service.js';

const tableNames = ['_migrations', 'children', 'parents', 'session'];
const columns = [
  { table_name: '_migrations', column_name: 'id', ordinal_position: 1, data_type: 'integer', udt_name: 'int4', is_nullable: 'NO', column_default: null, is_identity: 'NO', is_generated: 'NEVER' },
  { table_name: 'children', column_name: 'id', ordinal_position: 1, data_type: 'uuid', udt_name: 'uuid', is_nullable: 'NO', column_default: null, is_identity: 'NO', is_generated: 'NEVER' },
  { table_name: 'children', column_name: 'parent_id', ordinal_position: 2, data_type: 'uuid', udt_name: 'uuid', is_nullable: 'NO', column_default: null, is_identity: 'NO', is_generated: 'NEVER' },
  { table_name: 'parents', column_name: 'id', ordinal_position: 1, data_type: 'uuid', udt_name: 'uuid', is_nullable: 'NO', column_default: null, is_identity: 'NO', is_generated: 'NEVER' },
  { table_name: 'session', column_name: 'sid', ordinal_position: 1, data_type: 'character varying', udt_name: 'varchar', is_nullable: 'NO', column_default: null, is_identity: 'NO', is_generated: 'NEVER' }
];
const constraints = [
  { child_table: 'children', parent_table: 'parents', conname: 'children_parent_id_fkey', constraint_type: 'f', condeferrable: false, condeferred: false, definition: 'FOREIGN KEY (parent_id) REFERENCES parents(id)' }
];
const storedFiles = new Map();
const statements = [];
let testService;

function fakeClient() {
  return {
    query: vi.fn(async (sql) => {
      statements.push(sql);
      if (sql.startsWith('SELECT table_name FROM information_schema.tables')) {
        return { rows: tableNames.map(table_name => ({ table_name })) };
      }
      if (sql.startsWith('SELECT table_name, column_name')) return { rows: columns };
      if (sql.startsWith('SELECT child.relname AS child_table')) return { rows: constraints };
      if (sql === 'SELECT * FROM public."parents"') {
        return { rows: [{ id: '00000000-0000-4000-8000-000000000001' }], rowCount: 1 };
      }
      if (sql === 'SELECT * FROM public."children"') {
        return { rows: [{ id: '00000000-0000-4000-8000-000000000002', parent_id: '00000000-0000-4000-8000-000000000001' }], rowCount: 1 };
      }
      if (sql.startsWith('SELECT pg_get_serial_sequence')) return { rows: [{ sequence: null }] };
      return { rows: [], rowCount: 0 };
    }),
    release: vi.fn()
  };
}

beforeEach(() => {
  storedFiles.clear();
  statements.length = 0;
  const client = fakeClient();
  const storage = {
    upload: vi.fn(async (key, buffer) => {
      storedFiles.set(key, Buffer.from(buffer));
      return key;
    }),
    download: vi.fn(async key => {
      const buffer = storedFiles.get(key);
      return buffer ? { buffer, contentType: 'application/octet-stream' } : null;
    }),
    list: vi.fn(async () => [...storedFiles.keys()].map(key => ({
      name: key.split('/').pop(),
      metadata: { size: storedFiles.get(key).length }
    }))),
    remove: vi.fn(async key => storedFiles.delete(key))
  };
  testService = backupService.createBackupService({
    databasePool: { connect: vi.fn().mockResolvedValue(client) },
    storage
  });
});

afterEach(() => vi.restoreAllMocks());

describe('database backup and restore', () => {
  it('creates a private, chunked backup and restores rows in foreign-key order', async () => {
    const created = await testService.createBackup({ kind: 'manual' });
    expect(created.tableCount).toBe(2);
    expect(created.rowCount).toBe(2);
    expect(storedFiles.has(`backups/${created.filename}`)).toBe(true);

    const [listed] = await testService.listBackups(5);
    expect(listed.filename).toBe(created.filename);
    const restored = await testService.restoreBackup(created.filename);
    expect(restored).toMatchObject({ filename: created.filename, tableCount: 2, rowCount: 2 });

    const truncate = statements.findIndex(statement => statement.startsWith('TRUNCATE TABLE'));
    const parentInsert = statements.findIndex(statement => statement.startsWith('INSERT INTO public."parents"'));
    const childInsert = statements.findIndex(statement => statement.startsWith('INSERT INTO public."children"'));
    expect(truncate).toBeGreaterThan(-1);
    expect(statements[truncate]).not.toContain('"_migrations"');
    expect(statements[truncate]).not.toContain('"session"');
    expect(parentInsert).toBeLessThan(childInsert);
  });

  it('refuses a corrupted backup before truncating current data', async () => {
    const created = await testService.createBackup({ kind: 'manual' });
    const partKey = [...storedFiles.keys()].find(key => key.includes('.part-'));
    storedFiles.set(partKey, Buffer.from('corrupted backup bytes'));
    statements.length = 0;

    await expect(testService.restoreBackup(created.filename)).rejects.toThrow(/integrity check/);
    expect(statements.some(statement => statement.startsWith('TRUNCATE TABLE'))).toBe(false);
  });
});
