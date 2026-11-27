const { pool } = require('../src/db/connection');

async function run() {
  const policies = await pool.query(`
    SELECT tablename, policyname, cmd, roles, qual, with_check 
    FROM pg_policies 
    WHERE tablename = 'classes';
  `);
  console.log(JSON.stringify(policies.rows, null, 2));
  await pool.end();
}

run().catch(console.error);
