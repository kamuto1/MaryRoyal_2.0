const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres' });
  const r = await p.query(`SELECT cs.id, cs.grade, cs.subject, COUNT(cc.id)::int AS total,
    COUNT(cc.id) FILTER (WHERE cc.status='pending')::int AS pending
    FROM curriculum_sources cs LEFT JOIN curriculum_candidates cc ON cc.source_id=cs.id
    GROUP BY cs.id HAVING COUNT(cc.id)>0 ORDER BY pending DESC LIMIT 10`);
  console.log(r.rows);
  await p.end();
})();
