#!/usr/bin/env node
'use strict';

/**
 * migrate.js - Run SQL migrations against local Postgres
 * Usage: node src/db/migrate.js
 */

require('dotenv').config({ path: '.env.local' });

const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'supabase', 'migrations');

async function migrate() {
  const databaseUrl = new URL(process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:54322/postgres');
  const usesSupabase = /\.supabase\.(?:co|com)$/i.test(databaseUrl.hostname);
  if (usesSupabase) {
    for (const parameter of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey']) databaseUrl.searchParams.delete(parameter);
  }
  const pool = new Pool({
    connectionString: databaseUrl.toString(),
    ...(usesSupabase ? { ssl: { ca: fs.readFileSync(path.join(__dirname, '..', '..', 'certs', 'supabase-prod-ca-2021.crt'), 'utf8') } } : {})
  });

  let client;
  try {
    client = await pool.connect();
    console.log('Connected to database.');

    // Create migrations tracking table if it doesn't exist
    await client.query(`
      CREATE TABLE IF NOT EXISTS _migrations (
        id SERIAL PRIMARY KEY,
        name TEXT UNIQUE NOT NULL,
        applied_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    // Read migration files sorted by name
    const files = fs.readdirSync(MIGRATIONS_DIR)
      .filter(f => f.endsWith('.sql'))
      .sort();

    if (files.length === 0) {
      console.log('No migration files found in', MIGRATIONS_DIR);
      return;
    }

    // Get already-applied migrations
    const { rows: applied } = await client.query('SELECT name FROM _migrations ORDER BY name');
    const appliedSet = new Set(applied.map(r => r.name));

    let count = 0;
    for (const file of files) {
      if (appliedSet.has(file)) {
        console.log(`  ✓ ${file} (already applied)`);
        continue;
      }

      const filePath = path.join(MIGRATIONS_DIR, file);
      let sql = fs.readFileSync(filePath, 'utf8');
      // A previous deployment may have created a policy before its migration
      // history was recorded. Replacing policies from the migration source is
      // safe and makes a retried migration converge on the declared policy.
      sql = sql.replace(
        /(^|\n)([ \t]*CREATE POLICY\s+("[^"]+"|[A-Za-z_][A-Za-z0-9_]*)\s+ON\s+("[^"]+"|[A-Za-z_][A-Za-z0-9_]*))/gim,
        (_match, lineBreak, statement, policy, table) => `${lineBreak}DROP POLICY IF EXISTS ${policy} ON ${table};\n${statement}`,
      );
      const nonTransactional = /^--\s*pg-delta:\s*transaction=false\s*$/i.test(sql.split(/\r?\n/, 1)[0] || '');

      console.log(`  → Applying ${file}...`);
      if (nonTransactional) {
        await client.query(sql);
        await client.query('INSERT INTO _migrations (name) VALUES ($1)', [file]);
        console.log(`  ✓ ${file} applied successfully (without transaction)`);
        count++;
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO _migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        console.log(`  ✓ ${file} applied successfully`);
        count++;
      } catch (err) {
        await client.query('ROLLBACK');
        console.error(`  ✗ ${file} failed:`, err.message);
        throw err;
      }
    }

    console.log(`\nMigration complete. ${count} new migration(s) applied.`);
  } catch (err) {
    console.error('Migration error:', err.message);
    process.exit(1);
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

migrate();
