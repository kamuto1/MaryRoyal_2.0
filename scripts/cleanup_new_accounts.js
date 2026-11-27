const { authQuery } = require('../src/db/connection');
(async () => {
  await authQuery(`DELETE FROM audit_log WHERE actor_id IN (SELECT id FROM profiles WHERE username LIKE 'newteacher_%' OR username LIKE 'newparent_%')`);
  await authQuery(`UPDATE classes SET class_teacher_id=NULL WHERE class_teacher_id IN (SELECT id FROM profiles WHERE username LIKE 'newteacher_%')`);
  await authQuery(`UPDATE class_subjects SET teacher_id=NULL WHERE teacher_id IN (SELECT id FROM profiles WHERE username LIKE 'newteacher_%')`);
  await authQuery(`DELETE FROM guardians WHERE user_id IN (SELECT id FROM profiles WHERE username LIKE 'newparent_%')`);
  await authQuery(`DELETE FROM profiles WHERE username LIKE 'newteacher_%' OR username LIKE 'newparent_%'`);
  await authQuery(`DELETE FROM classes WHERE name='New Account Fixture'`);
  console.log('cleaned');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
