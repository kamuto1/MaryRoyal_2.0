require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  const ids = [
    '176df9de-33c7-48e0-bb86-cdec9829b954',
    '92dbf6c1-2b4b-41dd-816f-1b8e828c26ca',
    'c0253516-be71-4026-9cbf-753feb81349f',
    '41552b0d-891a-428b-8b39-1a1b78f533fe'
  ];
  const r = await p.query(
    `WITH RECURSIVE doomed AS (
       SELECT id FROM curriculum_items WHERE id = ANY($1::uuid[]) AND approved_at IS NULL
       UNION
       SELECT ci.id FROM curriculum_items ci JOIN doomed d ON ci.parent_id = d.id WHERE ci.approved_at IS NULL
     )
     DELETE FROM curriculum_items WHERE id IN (SELECT id FROM doomed) RETURNING id`,
    [ids]
  );
  console.log('Removed scheme-cover header items and children:', r.rowCount);
  await p.end();
})();
