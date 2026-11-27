require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  const assigned = (await p.query(
    `SELECT p.username, p.id, cs.class_id FROM profiles p
     JOIN class_subjects cs ON cs.teacher_id = p.id
     WHERE p.role='teacher' ORDER BY p.username LIMIT 1`
  )).rows[0];
  console.log('assigned', assigned);
  const un = (await p.query(
    `SELECT p.username, p.id, p.must_change_password FROM profiles p
     WHERE p.role='teacher' AND NOT EXISTS (
       SELECT 1 FROM class_subjects cs WHERE cs.teacher_id=p.id AND cs.class_id=$1)
     LIMIT 1`, [assigned.class_id]
  )).rows;
  console.log('unassigned', un);
  await p.end();
})();
