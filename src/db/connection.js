require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('node:fs');
const path = require('node:path');

const securityContext = new AsyncLocalStorage();
const activeTransaction = new AsyncLocalStorage();
const supabaseSsl = process.env.VERCEL
  ? { ca: fs.readFileSync(path.resolve(__dirname, '..', '..', 'certs', 'supabase-prod-ca-2021.crt'), 'utf8') }
  : undefined;
const configuredPoolMax = Number.parseInt(process.env.DB_POOL_MAX || '', 10);
const poolMax = Number.isInteger(configuredPoolMax) && configuredPoolMax >= 1 && configuredPoolMax <= 20
  ? configuredPoolMax
  : (process.env.VERCEL ? 1 : 20);
const databaseUrl = new URL(
  process.env.DATABASE_URL || process.env.POSTGRES_URL || 'postgresql://postgres:postgres@localhost:5432/postgres'
);

// node-postgres replaces the explicit `ssl` config when SSL parameters are
// present in `connectionString`. On Vercel, remove them so the bundled
// Supabase CA below remains active and the server certificate is verified.
const poolDatabaseUrl = new URL(databaseUrl);
if (supabaseSsl) {
  for (const parameter of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey']) {
    poolDatabaseUrl.searchParams.delete(parameter);
  }
}

if (process.env.VERCEL
    && /^db\..+\.supabase\.co$/i.test(databaseUrl.hostname)
    && databaseUrl.port !== '6543') {
  console.warn('Supabase direct database URL detected on Vercel; configure the project transaction pooler URL for serverless traffic.');
}

const pool = new Pool({
  connectionString: poolDatabaseUrl.toString(),
  ...(supabaseSsl ? { ssl: supabaseSsl } : {}),
  max: poolMax,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
  keepAlive: true
});
pool.on('error', error => {
  console.error('Unexpected idle PostgreSQL client error:', error.message);
});

function sqlLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function transactionSetupSql(context) {
  return `BEGIN;
    SET LOCAL ROLE mrs_app;
    SET LOCAL search_path TO public, extensions;
    SELECT set_config('app.user_id', ${sqlLiteral(context.id || '')}, TRUE),
           set_config('app.role', ${sqlLiteral(context.role || 'anonymous')}, TRUE);`;
}

// Helper to run a single query
async function query(text, params) {
  const start = Date.now();
  const activeClient = activeTransaction.getStore();
  if (activeClient) {
    const result = await activeClient.query(text, params);
    const duration = Date.now() - start;
    if (process.env.NODE_ENV === 'development' && duration > 500) {
      console.warn(`Slow query (${duration}ms; pool wait 0ms; execution ${duration}ms):`, text.substring(0, 100));
    }
    return result;
  }
  const context = securityContext.getStore() || { id: null, role: 'anonymous' };
  const connectStarted = Date.now();
  const client = await pool.connect();
  const poolWaitMs = Date.now() - connectStarted;
  const queryStarted = Date.now();
  let res;
  try {
    await client.query(transactionSetupSql(context));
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
    const executionMs = Date.now() - queryStarted;
    console.warn(`Slow query (${duration}ms; pool wait ${poolWaitMs}ms; execution ${executionMs}ms):`, text.substring(0, 100));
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
    const context = securityContext.getStore() || { id: null, role: 'anonymous' };
    await client.query(transactionSetupSql(context));
    const result = await activeTransaction.run(client, () => callback(client));
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

function transactionHandler(handler) {
  return async function requestTransactionHandler(req, res, next) {
    try {
      return await transaction(() => handler(req, res, next));
    } catch (error) {
      return next(error);
    }
  };
}

function runWithSecurityContext(user, callback) {
  return securityContext.run({
    id: user?.id || null,
    role: user?.role || 'anonymous',
    requestAuditRecorded: false
  }, callback);
}

function markRequestAuditRecorded() {
  const context = securityContext.getStore();
  if (context) context.requestAuditRecorded = true;
}

function isRequestAuditRecorded() {
  return Boolean(securityContext.getStore()?.requestAuditRecorded);
}

module.exports = {
  pool, query, queryOne, queryAll, transaction, transactionHandler,
  runWithSecurityContext, authQuery, authQueryOne,
  markRequestAuditRecorded, isRequestAuditRecorded
};
