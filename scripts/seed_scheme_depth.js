const { pool } = require('../src/db/connection');

async function run() {
  const count = await pool.query('SELECT COUNT(*) FROM scheme_weeks');
  console.log('scheme_weeks count:', count.rows[0].count);

  await pool.query(`
    UPDATE scheme_weeks
    SET 
      activities = '1. Group discussions on core concepts
2. Hands-on practical classroom investigation
3. Individual learner guided exercise and workbook tasks',
      suggested_resources = '1. KICD Curriculum Design Approved Handbook
2. Standard course textbooks and charts
3. Local realia and digital multimedia learning aids',
      assessment = '1. Teacher observation and oral questioning
2. Practical task performance evaluation
3. Written workbook self-assessment exercises',
      key_inquiry_questions = '1. What are the key properties of the topic under study?
2. How does this concept apply in our daily environment?
3. What conclusions can we draw from our observations?'
  `);
  console.log('Updated all scheme_weeks with full 3-item depth!');
  await pool.end();
}

run().catch(console.error);
