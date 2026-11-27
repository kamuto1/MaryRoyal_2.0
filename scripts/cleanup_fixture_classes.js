require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  const ids = (await p.query(
    `SELECT id, name FROM classes WHERE name ~ 'Crawl|Fixture|Assistant Test|Import Boundary'`
  )).rows.map(r => r.id);
  console.log('Fixture classes found:', ids.length);
  for (const id of ids) {
    for (const sql of [
      `DELETE FROM attendance_records WHERE register_id IN (SELECT id FROM attendance_registers WHERE class_id=$1)`,
      `DELETE FROM attendance_amendments WHERE register_id IN (SELECT id FROM attendance_registers WHERE class_id=$1)`,
      `DELETE FROM attendance_registers WHERE class_id=$1`,
      `DELETE FROM fee_structures WHERE class_id=$1`,
      `DELETE FROM class_subjects WHERE class_id=$1`,
      `DELETE FROM timetable_slots WHERE class_id=$1`,
      `DELETE FROM coverage_entries WHERE class_id=$1`,
      `DELETE FROM ratings WHERE class_id=$1`,
      `DELETE FROM payments WHERE learner_id IN (SELECT id FROM learners WHERE class_id=$1)`,
      `DELETE FROM marks WHERE learner_id IN (SELECT id FROM learners WHERE class_id=$1)`,
      `DELETE FROM learners WHERE class_id=$1`,
      `DELETE FROM schemes WHERE class_id=$1`,
      `DELETE FROM classes WHERE id=$1`
    ]) {
      try { await p.query(sql, [id]); } catch (e) { console.log('skip:', e.message.slice(0, 80)); }
    }
  }
  await p.end();
})();
