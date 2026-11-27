require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres' });
  const r = await p.query(
    `SELECT COUNT(*)::int AS total, COUNT(key_inquiry_questions)::int AS ki,
            COUNT(suggested_assessment)::int AS sa, COUNT(learning_resources)::int AS lr,
            COUNT(extra_field_pages)::int AS pg FROM curriculum_candidates`
  );
  console.log(r.rows);
  const r2 = await p.query(
    `SELECT id, key_inquiry_questions, extra_field_pages
     FROM curriculum_candidates WHERE key_inquiry_questions IS NOT NULL LIMIT 2`
  );
  console.log(r2.rows);
  await p.end();
})();
