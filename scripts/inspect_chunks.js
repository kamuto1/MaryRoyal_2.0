require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  console.log((await p.query(`SELECT column_name FROM information_schema.columns WHERE table_name='curriculum_chunks' ORDER BY ordinal_position`)).rows.map(r => r.column_name));
  console.log((await p.query(`SELECT grade, subject, page_no, left(source_text, 80) AS txt FROM curriculum_chunks LIMIT 3`)).rows);
  console.log((await p.query(`SELECT grade, subject, item_type, left(item_text, 60) AS txt, source_page, approval_origin FROM curriculum_items WHERE approved_at IS NOT NULL LIMIT 10`)).rows);
  await p.end();
})();
