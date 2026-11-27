require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres' });
  const r = await p.query('SELECT id, item_number, source_document, status FROM pilot_feedback_items ORDER BY item_number');
  console.log(r.rows);
  await p.end();
})();
