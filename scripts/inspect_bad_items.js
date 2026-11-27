require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  const ids = ['176df9de-33c7-48e0-bb86-cdec9829b954','92dbf6c1-2b4b-41dd-816f-1b8e828c26ca','c0253516-be71-4026-9cbf-753feb81349f','41552b0d-891a-428b-8b39-1a1b78f533fe'];
  for (const id of ids) {
    const r = await p.query(`SELECT grade, subject, source_page, item_text, source_text FROM curriculum_items WHERE id=$1`, [id]);
    const it = r.rows[0];
    const c = await p.query(`SELECT source_text FROM curriculum_chunks WHERE grade=$1 AND LOWER(subject)=LOWER($2) AND page_no=$3 ORDER BY id`, [it.grade, it.subject, it.source_page]);
    console.log('ITEM', id, '\n item_text:', String(it.item_text).slice(0,160), '\n source_text tail:', String(it.source_text).slice(-120));
    console.log(' chunks:', c.rows.map(x => String(x.source_text).slice(0,80)));
    console.log('contains item_text:', c.rows.some(x => x.source_text.includes(it.item_text)));
  }
  await p.end();
})();
