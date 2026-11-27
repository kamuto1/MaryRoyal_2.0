require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  for (const t of ['curriculum_sources', 'curriculum_items', 'schemes', 'scheme_weeks', 'lesson_plans', 'coverage_entries']) {
    const r = await p.query(`SELECT count(*) FILTER (WHERE archived)::int archived, count(*)::int total FROM ${t}`);
    console.log(t, r.rows[0]);
  }
  await p.end();
})();
