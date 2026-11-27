require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  const r = await p.query(
    `SELECT grade, subject, COUNT(*)::int AS items,
            COUNT(*) FILTER (WHERE source_text IS NOT NULL)::int AS with_text,
            COUNT(*) FILTER (WHERE source_page IS NOT NULL)::int AS with_page,
            COUNT(*) FILTER (WHERE approved_at IS NOT NULL)::int AS approved
     FROM curriculum_items WHERE superseded_at IS NULL GROUP BY grade, subject ORDER BY grade, subject`
  );
  console.log(JSON.stringify(r.rows, null, 1));
  console.log('total', r.rows.reduce((n, row) => n + row.items, 0));
  await p.end();
})();
