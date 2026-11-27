require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres' });
  const q = async (sql) => (await p.query(sql)).rows;
  console.log(await q(`SELECT date_trunc('minute', approved_at) AS minute, COUNT(*)::int AS n
    FROM curriculum_items WHERE approved_at IS NOT NULL GROUP BY 1 ORDER BY 1 DESC LIMIT 20`));
  console.log(await q(`SELECT p.username, COUNT(*)::int AS n FROM curriculum_items ci LEFT JOIN profiles p ON p.id=ci.approved_by
    WHERE ci.approved_at IS NOT NULL GROUP BY p.username`));
  console.log(await q(`SELECT COUNT(*)::int AS n FROM curriculum_items WHERE source_text IS NOT NULL`));
  await p.end();
})();
