/** One-off cleanup of stale grade-99 "Pipeline Test" fixtures left by an earlier failed test teardown. */
require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
const p = new Pool({ connectionString: process.env.DATABASE_URL });

(async () => {
  const items = await p.query("DELETE FROM curriculum_items WHERE grade=99 OR subject LIKE 'Pipeline Test%' RETURNING id");
  const approvals = await p.query("DELETE FROM curriculum_approvals WHERE grade=99 OR LOWER(subject) LIKE 'pipeline test%' RETURNING id");
  const sourceIds = (await p.query("SELECT id FROM curriculum_sources WHERE grade=99 OR subject LIKE 'Pipeline Test%'")).rows.map(r => r.id);
  let weeks = 0, schemes = 0, candidates = 0, logs = 0;
  for (const id of sourceIds) {
    weeks += (await p.query('DELETE FROM scheme_weeks WHERE scheme_id IN (SELECT id FROM schemes WHERE design_id=$1)', [id])).rowCount;
    schemes += (await p.query('DELETE FROM schemes WHERE design_id=$1', [id])).rowCount;
    candidates += (await p.query('DELETE FROM curriculum_candidates WHERE source_id=$1', [id])).rowCount;
    logs += (await p.query('DELETE FROM kicd_processing_log WHERE source_id=$1', [id])).rowCount;
  }
  const sources = await p.query("DELETE FROM curriculum_sources WHERE grade=99 OR subject LIKE 'Pipeline Test%' RETURNING id");
  const notices = await p.query("DELETE FROM user_notifications WHERE message LIKE 'Pipeline fixture%' RETURNING id");
  console.log({
    items: items.rowCount, approvals: approvals.rowCount, weeks, schemes, candidates, logs,
    sources: sources.rowCount, notices: notices.rowCount
  });
  await p.end();
})().catch(err => { console.error(err); process.exit(1); });
