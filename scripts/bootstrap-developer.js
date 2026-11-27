#!/usr/bin/env node
'use strict';

require('dotenv').config({ path: '.env.local' });

const { Pool } = require('pg');
const { normalizeUsername } = require('../src/lib/usernames');

async function bootstrapDeveloper() {
  if (process.env.NODE_ENV !== 'production') {
    throw new Error('This command is reserved for the production database.');
  }

  const username = normalizeUsername(process.env.BOOTSTRAP_DEV_USERNAME || '');
  const password = process.env.BOOTSTRAP_DEV_PASSWORD || '';
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must target the production database.');
  if (!username) throw new Error('Set BOOTSTRAP_DEV_USERNAME before running this command.');
  if (password.length < 16) throw new Error('BOOTSTRAP_DEV_PASSWORD must be at least 16 characters.');

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('mrs-bootstrap-developer'))");

    const existing = await client.query("SELECT id FROM profiles WHERE role = 'developer' LIMIT 1");
    if (existing.rowCount) {
      await client.query('ROLLBACK');
      throw new Error('A developer account already exists; bootstrap stopped without changes.');
    }

    const inserted = await client.query(
      `INSERT INTO profiles
         (role, full_name, username, password_hash, status, must_change_password, profile_completed)
       VALUES
         ('developer', 'System Developer', $1, crypt($2, gen_salt('bf')), 'active', TRUE, FALSE)
       RETURNING id`,
      [username, password]
    );
    await client.query('COMMIT');
    console.log(`Developer account created for username: ${username}`);
    console.log('The account must change its password at first sign-in.');
    return inserted.rows[0].id;
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

bootstrapDeveloper().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
