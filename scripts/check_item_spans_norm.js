require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  const items = (await p.query(
    `SELECT id, grade, subject, source_page, source_text, item_text
     FROM curriculum_items WHERE superseded_at IS NULL AND source_text IS NOT NULL AND source_page IS NOT NULL`
  )).rows;
  let ok = 0; const bad = [];
  for (const item of items) {
    const c = await p.query(
      `SELECT source_text FROM curriculum_chunks WHERE grade=$1 AND LOWER(subject)=LOWER($2) AND page_no=$3`,
      [item.grade, item.subject, item.source_page]
    );
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    if (c.rows.some(r => norm(r.source_text).includes(norm(item.source_text)))) ok++;
    else bad.push(item);
  }
  console.log({ total: items.length, ok, bad: bad.length });
  console.log(bad.slice(0, 10).map(b => ({ id: b.id, grade: b.grade, subject: b.subject, page: b.source_page, text: String(b.source_text).slice(0, 100) })));
  await p.end();
})();
