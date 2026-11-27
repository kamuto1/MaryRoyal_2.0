require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  const patterns = ['newteacher_%', 'htteacher_%', 'gate_%', 'pwcheck_%', 'profile_%', 'crawl_%', 'crawlclass_%', 'newparent_%'];
  let total = 0;
  for (const pattern of patterns) {
    const ids = (await p.query(`SELECT id FROM profiles WHERE username LIKE $1`, [pattern])).rows.map(r => r.id);
    for (const id of ids) {
      await p.query(`DELETE FROM "session" WHERE sess->'user'->>'id' = $1`, [id]);
      await p.query(`DELETE FROM learner_guardians WHERE guardian_id IN (SELECT id FROM guardians WHERE user_id=$1)`, [id]);
      await p.query(`DELETE FROM guardians WHERE user_id=$1`, [id]);
      await p.query(`DELETE FROM welfare_members WHERE user_id=$1`, [id]);
      await p.query(`DELETE FROM staff_payroll WHERE staff_id=$1`, [id]);
      await p.query(`UPDATE class_subjects SET teacher_id=NULL WHERE teacher_id=$1`, [id]);
      await p.query(`UPDATE classes SET class_teacher_id=NULL WHERE class_teacher_id=$1`, [id]);
      await p.query(`DELETE FROM audit_log WHERE actor_id=$1`, [id]);
      await p.query(`DELETE FROM profiles WHERE id=$1`, [id]);
      total += 1;
    }
  }
  console.log('Removed leftover test profiles:', total);
  await p.end();
})();
