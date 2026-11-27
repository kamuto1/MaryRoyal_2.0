require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  const r = await p.query(
    `SELECT ci.grade, ci.subject, ci.source_page, ci.source_text
     FROM curriculum_items ci
     WHERE ci.superseded_at IS NULL AND ci.source_text IS NOT NULL AND ci.source_page IS NOT NULL`
  );
  let ok = 0; let bad = 0; const examples = [];
  for (const item of r.rows) {
    const c = await p.query(
      `SELECT 1 FROM curriculum_chunks WHERE grade=$1 AND LOWER(subject)=LOWER($2) AND page_no=$3 AND source_text LIKE '%'||$4||'%' LIMIT 1`,
      [item.grade, item.subject, item.source_page, item.source_text]
    );
    if (c.rowCount) ok++; else { bad++; if (examples.length < 5) examples.push(item); }
  }
  console.log({ total: r.rows.length, ok, bad, examples });
  await p.end();
})();
