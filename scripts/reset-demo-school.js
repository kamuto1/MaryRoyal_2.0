#!/usr/bin/env node
'use strict';

// Restores the public application data for the Demo School walkthrough.
// This is deliberately pinned to the LearnHub Supabase project so this job
// cannot be pointed at Mary Royal by accidentally swapping a GitHub secret.

require('dotenv').config({ path: '.env.local' });

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { Pool } = require('pg');

const DEMO_PROJECT_REF = 'otliuokzbihyktmphnmd';

function getDatabaseUrl() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required.');

  const url = new URL(connectionString);
  const username = decodeURIComponent(url.username);
  const refFromPoolerUser = username.match(/^postgres\.([a-z0-9]+)$/i)?.[1];
  const refFromDirectHost = url.hostname.match(/^db\.([a-z0-9]+)\.supabase\.co$/i)?.[1];
  const actualRef = refFromPoolerUser || refFromDirectHost;
  if (actualRef !== DEMO_PROJECT_REF) {
    throw new Error(`Refusing reset: DATABASE_URL must target Demo School project ${DEMO_PROJECT_REF}.`);
  }

  return connectionString;
}

async function resetDemoSchool() {
  const connectionString = getDatabaseUrl();
  const pool = new Pool({ connectionString });
  let client;

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const { rows } = await client.query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
        AND table_name <> '_migrations'
        AND NOT EXISTS (
          SELECT 1
          FROM pg_depend dependency
          JOIN pg_class relation ON dependency.objid = relation.oid
          WHERE dependency.classid = 'pg_class'::regclass
            AND dependency.deptype = 'e'
            AND relation.relname = information_schema.tables.table_name
            AND relation.relnamespace = 'public'::regnamespace
        )
      ORDER BY table_name
    `);

    if (!rows.length) throw new Error('No application tables found; refusing an empty reset target.');

    const tableNames = rows.map(({ table_name }) => `public."${table_name.replaceAll('"', '""')}"`);
    await client.query(`TRUNCATE TABLE ${tableNames.join(', ')} RESTART IDENTITY CASCADE`);
    await client.query('COMMIT');
    console.log(`Cleared ${tableNames.length} Demo School application tables; migration history is preserved.`);
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    if (client) client.release();
    await pool.end();
  }

  const seedEnv = {
    ...process.env,
    ALLOW_DEMO_SEED: 'true',
    NODE_ENV: 'development',
    DATABASE_URL: connectionString,
  };
  const seed = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'db', 'seed.js')], {
    env: seedEnv,
    stdio: 'inherit',
  });
  if (seed.error) throw seed.error;
  if (seed.status !== 0) throw new Error(`Demo seed failed with exit code ${seed.status}.`);
  console.log('Demo School baseline data has been restored.');
}

resetDemoSchool().catch((error) => {
  console.error('Demo School reset failed:', error.message);
  process.exitCode = 1;
});
