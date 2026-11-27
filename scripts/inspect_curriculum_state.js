require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres' });
  const q = async (sql) => (await p.query(sql)).rows;
  console.log('approved total', await q('SELECT COUNT(*)::int AS n FROM curriculum_items WHERE approved_at IS NOT NULL'));
  console.log('approved with source_text', await q("SELECT COUNT(*)::int AS n FROM curriculum_items WHERE approved_at IS NOT NULL AND source_text IS NOT NULL"));
  console.log('by type', await q("SELECT item_type, COUNT(*)::int AS n FROM curriculum_items WHERE approved_at IS NOT NULL GROUP BY item_type"));
  console.log('approval gates', await q("SELECT COUNT(*)::int AS n FROM curriculum_approvals WHERE withdrawn_at IS NULL"));
  await p.end();
})();
