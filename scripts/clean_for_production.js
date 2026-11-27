#!/usr/bin/env node
'use strict';

/**
 * Production clean slate.
 *
 * Owner-authorized override of DEC-058: deletes all operational data and all
 * users, keeps only the school structure (classes, subjects) and the migration
 * ledger, then re-creates the essential master staff accounts with one-time
 * passwords that must be changed at first login.
 *
 * Usage: node scripts/clean_for_production.js
 * No DROP, no TRUNCATE: rows are removed with DELETE in FK-safe retry passes.
 */
require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const KEEP = new Set(['classes', 'subjects', '_migrations']);
const MASTER_ACCOUNTS = [
  { role: 'developer', full_name: 'System Developer', username: 'dev', section: null },
  { role: 'director', full_name: 'School Director', username: 'director', section: null },
  { role: 'head_teacher', full_name: 'Head Teacher', username: 'headteacher', section: null },
  { role: 'deputy', full_name: 'Deputy Head Teacher', username: 'deputy', section: null },
  { role: 'senior_teacher', full_name: 'Senior Teacher', username: 'seniorteacher', section: 'upper' },
  { role: 'teacher', full_name: 'Class Teacher', username: 'teacher', section: 'upper' },
  { role: 'secretary', full_name: 'School Secretary', username: 'secretary', section: null },
  { role: 'accountant', full_name: 'School Accountant', username: 'accountant', section: null },
  { role: 'non_teaching_staff', full_name: 'Non-teaching Staff', username: 'staff', section: null }
];

async function main() {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres'
  });
  const client = await pool.connect();
  try {
    const { rows } = await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename"
    );
    // Kept reference tables may still point at users; detach those links first.
    await client.query('UPDATE classes SET class_teacher_id = NULL WHERE class_teacher_id IS NOT NULL');

    const targets = rows.map(r => r.tablename).filter(t => !KEEP.has(t));
    let remaining = targets.slice();

    for (let pass = 1; pass <= 60 && remaining.length; pass += 1) {
      const blocked = [];
      let removedThisPass = 0;
      for (const table of remaining) {
        try {
          const result = await client.query(`DELETE FROM "${table}"`);
          removedThisPass += result.rowCount || 0;
        } catch (err) {
          blocked.push(table);
        }
      }
      const stillPopulated = [];
      for (const table of blocked) {
        const check = await client.query(`SELECT 1 FROM "${table}" LIMIT 1`);
        if (check.rows.length) stillPopulated.push(table);
      }
      remaining = stillPopulated;
      if (pass === 1 || remaining.length === 0 || pass % 10 === 0) {
        console.log(`pass ${pass}: removed ${removedThisPass} rows, ${remaining.length} tables pending`);
      }
    }
    if (remaining.length) {
      throw new Error(`Could not clear tables still referenced: ${remaining.join(', ')}`);
    }

    // Uploaded design PDFs are data, not reference material. Keep docs/kicd.
    const uploadDir = path.resolve('uploads/curriculum');
    let uploadsRemoved = 0;
    if (fs.existsSync(uploadDir)) {
      for (const file of fs.readdirSync(uploadDir)) {
        if (/\.pdf$/i.test(file)) {
          fs.unlinkSync(path.join(uploadDir, file));
          uploadsRemoved += 1;
        }
      }
    }

    const credentials = [];
    for (const account of MASTER_ACCOUNTS) {
      const temporaryPassword = crypto.randomBytes(12).toString('base64url');
      const hash = (await client.query(
        "SELECT crypt($1, gen_salt('bf')) AS hash", [temporaryPassword]
      )).rows[0].hash;
      await client.query(
        `INSERT INTO profiles
           (role, full_name, username, password_hash, status, must_change_password,
            profile_completed, section, email)
         VALUES ($1,$2,$3,$4,'active',TRUE,TRUE,$5,$6)`,
        [account.role, account.full_name, account.username, hash, account.section,
          `${account.username}@mrs.ac.ke`]
      );
      credentials.push({ username: account.username, role: account.role, temporaryPassword });
    }

    const counts = {};
    for (const table of ['profiles', 'classes', 'subjects', 'curriculum_sources',
      'curriculum_items', 'schemes', 'scheme_weeks', 'lesson_plans', 'learners',
      'marks', 'payments', 'audit_log', 'user_notifications', 'timetable_slots']) {
      const result = await client.query(`SELECT COUNT(*)::int AS n FROM "${table}"`);
      counts[table] = result.rows[0].n;
    }

    console.log('\nONE-TIME TEMPORARY PASSWORDS (not stored anywhere else):');
    for (const account of credentials) {
      console.log(`  ${account.username.padEnd(16)} ${account.role.padEnd(20)} ${account.temporaryPassword}`);
    }
    console.log('\nRemaining row counts:', JSON.stringify(counts));
    console.log(`Uploaded PDFs removed: ${uploadsRemoved}`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(err => {
  console.error('PRODUCTION CLEAN FAILED:', err.message);
  process.exit(1);
});
