require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  for (const [label, sql] of [
    ['sources failed/rejected', `SELECT count(*)::int n FROM curriculum_sources WHERE processing_status='failed' OR status='rejected'`],
    ['items superseded/script', `SELECT count(*)::int n FROM curriculum_items WHERE superseded_at IS NOT NULL OR approval_origin='script'`],
    ['schemes returned', `SELECT count(*)::int n FROM schemes WHERE status IN ('returned','rejected')`],
    ['schemes draft', `SELECT count(*)::int n FROM schemes WHERE status='draft'`]
  ]) {
    console.log(label, (await p.query(sql)).rows[0].n);
  }
  await p.end();
})();
