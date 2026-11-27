const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres' });
  const r = await p.query(`SELECT c.name, s.name AS subject, p.username FROM class_subjects cs JOIN classes c ON c.id=cs.class_id JOIN subjects s ON s.id=cs.subject_id JOIN profiles p ON p.id=cs.teacher_id WHERE p.username='teacher'`);
  console.log(r.rows);
  await p.end();
})();
