require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('node:fs');
const path = require('node:path');

const securityContext = new AsyncLocalStorage();
const supabaseSsl = process.env.VERCEL
  ? { ca: fs.readFileSync(path.resolve(__dirname, '..', '..', 'certs', 'supabase-prod-ca-2021.crt'), 'utf8') }
  : undefined;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || process.env.POSTGRES_URL || 'postgresql://postgres:postgres@localhost:5432/postgres',
  ...(supabaseSsl ? { ssl: supabaseSsl } : {}),
  max: process.env.VERCEL ? 4 : 20
});

// Helper to run a single query
async function query(text, params) {
  const start = Date.now();
  const context = securityContext.getStore() || { id: null, role: 'anonymous' };
  const client = await pool.connect();
  let res;
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE mrs_app');
    await client.query('SET LOCAL search_path TO public, extensions');
    await client.query(`SELECT set_config('app.user_id', $1, TRUE), set_config('app.role', $2, TRUE)`, [context.id || '', context.role || 'anonymous']);
    res = await client.query(text, params);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  const duration = Date.now() - start;
  if (process.env.NODE_ENV === 'development' && duration > 500) {
    console.warn(`Slow query (${duration}ms):`, text.substring(0, 100));
  }
  return res;
}

// Helper to get a single row
async function queryOne(text, params) {
  const res = await query(text, params);
  return res.rows[0] || null;
}

// Helper to get all rows
async function queryAll(text, params) {
  const res = await query(text, params);
  return res.rows;
}

// Credential lookup and lockout bookkeeping run before a session principal exists.
async function authQuery(text, params) {
  return pool.query(text, params);
}
async function authQueryOne(text, params) {
  const result = await authQuery(text, params);
  return result.rows[0] || null;
}

// Transaction helper
async function transaction(callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const context = securityContext.getStore() || { id: null, role: 'anonymous' };
    await client.query('SET LOCAL ROLE mrs_app');
    await client.query('SET LOCAL search_path TO public, extensions');
    await client.query(`SELECT set_config('app.user_id', $1, TRUE), set_config('app.role', $2, TRUE)`, [context.id || '', context.role || 'anonymous']);
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

function runWithSecurityContext(user, callback) {
  return securityContext.run({ id: user?.id || null, role: user?.role || 'anonymous' }, callback);
}

module.exports = { pool, query, queryOne, queryAll, transaction, runWithSecurityContext, authQuery, authQueryOne };
