require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { extractPagesWithPdfParse } = require('../src/lib/kicd-extractor');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  const items = (await p.query(
    `SELECT ci.grade, ci.subject, ci.source_page, ci.source_text, cs.pdf_path
     FROM curriculum_items ci
     JOIN curriculum_sources cs ON LOWER(cs.subject)=LOWER(ci.subject) AND cs.grade=ci.grade
     WHERE ci.superseded_at IS NULL AND ci.source_text IS NOT NULL AND ci.source_page IS NOT NULL
     LIMIT 8`
  )).rows;
  const cache = {};
  for (const item of items) {
    if (!cache[item.pdf_path]) cache[item.pdf_path] = await extractPagesWithPdfParse(fs.readFileSync(path.resolve(String(item.pdf_path).replace(/^\//, ''))));
    const pages = cache[item.pdf_path];
    const page = pages[item.source_page - 1];
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    console.log(item.grade, item.subject, item.source_page, !!page,
      page && page.text.includes(item.source_text),
      page && norm(page.text).includes(norm(item.source_text)));
  }
  await p.end();
})();
