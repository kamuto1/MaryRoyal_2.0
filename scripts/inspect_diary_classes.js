require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres' });
  const t = (await p.query("SELECT id FROM profiles WHERE username='teacher'")).rows[0];
  const r = await p.query(`SELECT c.id, c.name, c.class_teacher_id,
    EXISTS(SELECT 1 FROM class_subjects cs WHERE cs.class_id=c.id AND cs.teacher_id=$1) AS teaches
    FROM classes c ORDER BY c.name`, [t.id]);
  console.log(r.rows);
  await p.end();
})();
