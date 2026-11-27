require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  console.log((await p.query(
    `SELECT username, must_change_password FROM profiles
     WHERE username LIKE 'unassigned%' OR username LIKE 'katiemathews%'
        OR username IN ('teacher','teacher1')`
  )).rows);
  await p.end();
})();
