// Temporary fixture query script
const {authQuery, authQueryOne} = require('../../src/db/connection');
async function main() {
  const learner = await authQueryOne(`SELECT l.id, l.full_name, l.user_id, p.username as learner_username, l.class_id FROM learners l JOIN profiles p ON p.id=l.user_id WHERE l.user_id IS NOT NULL AND l.status='active' LIMIT 1`);
  console.log('learner:', JSON.stringify(learner));

  const guardian = await authQueryOne(`SELECT g.id, p.username, p.id as user_id FROM guardians g JOIN learner_guardians lg ON lg.guardian_id=g.id JOIN profiles p ON p.id=g.user_id WHERE lg.learner_id=$1 LIMIT 1`, [learner.id]);
  console.log('guardian:', JSON.stringify(guardian));

  const exam = await authQueryOne(`SELECT id, name FROM exams WHERE status='active' LIMIT 1`);
  console.log('exam:', JSON.stringify(exam));

  // teacher with class assignment
  const teacher1 = await authQueryOne(`SELECT p.username, p.id, cs.class_id FROM profiles p JOIN class_subjects cs ON cs.teacher_id=p.id WHERE p.role='teacher' ORDER BY p.username LIMIT 1`);
  console.log('teacher1 (assigned):', JSON.stringify(teacher1));

  // teacher NOT assigned to teacher1's class
  const teacher2 = await authQueryOne(`SELECT p.username, p.id FROM profiles p WHERE p.role='teacher' AND p.id <> $1 AND NOT EXISTS (SELECT 1 FROM class_subjects cs WHERE cs.teacher_id=p.id AND cs.class_id=$2) LIMIT 1`, [teacher1.id, teacher1.class_id]);
  console.log('teacher2 (NOT assigned):', JSON.stringify(teacher2));

  // learner2 - different learner (not teacher1's)
  const learner2 = await authQueryOne(`SELECT l.id, l.user_id, p.username FROM learners l JOIN profiles p ON p.id=l.user_id WHERE l.user_id IS NOT NULL AND l.status='active' AND l.user_id <> $1 LIMIT 1`, [learner.user_id]);
  console.log('learner2:', JSON.stringify(learner2));

  // parent with guardian link to learner
  const parentGuardian = await authQueryOne(`SELECT p.username, p.id, lg.learner_id FROM profiles p JOIN guardians g ON g.user_id=p.id JOIN learner_guardians lg ON lg.guardian_id=g.id WHERE p.role='parent' LIMIT 1`);
  console.log('parent+learner:', JSON.stringify(parentGuardian));

  // staff/non-teaching user
  const staff = await authQueryOne(`SELECT username, id FROM profiles WHERE role='non_teaching_staff' LIMIT 1`);
  console.log('staff:', JSON.stringify(staff));

  const secretary = await authQueryOne(`SELECT username, id FROM profiles WHERE role='secretary' LIMIT 1`);
  console.log('secretary:', JSON.stringify(secretary));

  // exam results with class marks (teacher1 class)
  const marks = await authQueryOne(`SELECT m.exam_id, m.class_id FROM marks m JOIN class_subjects cs ON cs.class_id=m.class_id AND cs.teacher_id=$1 LIMIT 1`, [teacher1.id]);
  console.log('marks (teacher1 class):', JSON.stringify(marks));

  process.exit(0);
}
main().catch(e => { console.error(e.message, e.stack); process.exit(1); });
