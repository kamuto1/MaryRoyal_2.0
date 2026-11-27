const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres' });
  const r = await p.query('SELECT c.name, c.class_teacher_id, p.username FROM classes c LEFT JOIN profiles p ON p.id = c.class_teacher_id');
  console.log(r.rows);
  await p.end();
})();
