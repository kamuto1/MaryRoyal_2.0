#!/usr/bin/env node
'use strict';

// Keep integration tests away from the configured school database. This runner
// creates and rebuilds a dedicated, local demo database before each suite.
require('dotenv').config({ path: '.env.local' });

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const net = require('node:net');
const { Pool } = require('pg');

const databaseName = process.env.MRS_TEST_DATABASE || 'mrs_codex_test_20261124';
if (!/^mrs_codex_test_[a-z0-9_]+$/i.test(databaseName)) {
  throw new Error('MRS_TEST_DATABASE must begin with mrs_codex_test_; refusing to reset another database.');
}

const configuredUrl = process.env.MRS_TEST_DATABASE_URL || process.env.DATABASE_URL ||
  'postgresql://postgres:postgres@localhost:54322/postgres';
const testUrl = new URL(configuredUrl);
if (!['localhost', '127.0.0.1', '::1'].includes(testUrl.hostname)) {
  throw new Error('Tests require a local PostgreSQL server; refusing to create or reset a remote database.');
}

const adminUrl = new URL(testUrl);
adminUrl.pathname = '/postgres';
testUrl.pathname = `/${databaseName}`;

function run(script, env, args = []) {
  const result = spawnSync(process.execPath, [path.resolve(script), ...args], {
    cwd: path.resolve('.'),
    env,
    stdio: 'inherit'
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

async function main() {
  const [mode, ...testArgs] = process.argv.slice(2);
  const runE2E = mode === '--e2e';
  const admin = new Pool({ connectionString: adminUrl.toString(), max: 1 });
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName]);
    if (!exists.rowCount) {
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      console.log(`Created isolated test database ${databaseName}.`);
    }
  } finally {
    await admin.end();
  }

  const testPort = runE2E
    ? (process.env.MRS_E2E_PORT || String(await findAvailablePort()))
    : process.env.PORT;
  const testEnv = {
    ...process.env,
    DATABASE_URL: testUrl.toString(),
    NODE_ENV: 'test',
    ...(testPort ? { PORT: testPort } : {})
  };
  run('src/db/reset.js', testEnv);
  run('src/db/seed.js', { ...testEnv, ALLOW_DEMO_SEED: 'true' });
  if (runE2E) {
    run('node_modules/@playwright/test/cli.js', testEnv, ['test', ...testArgs]);
  } else {
    run('node_modules/vitest/vitest.mjs', testEnv, ['run', ...process.argv.slice(2)]);
  }
}

main().catch(error => {
  console.error(`Test database setup failed: ${error.message}`);
  process.exit(1);
});
