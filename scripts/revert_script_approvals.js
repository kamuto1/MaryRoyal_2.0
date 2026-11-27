require('dotenv').config({ path: '.env.local' });
const { authQuery, authQueryOne } = require('../src/db/connection');

(async () => {
  const before = await authQueryOne(`SELECT COUNT(*)::int AS n FROM curriculum_items WHERE approval_origin='script' AND approved_at IS NOT NULL`);
  const res = await authQuery(`
    UPDATE curriculum_items
    SET approved_by = NULL, approved_at = NULL, approval_origin = 'script', updated_at = NOW()
    WHERE approval_origin = 'script' AND approved_at IS NOT NULL
    RETURNING id`);
  // Revoke any subject-level approval gate that was opened by the same script run.
  const gates = await authQuery(`
    UPDATE curriculum_approvals SET withdrawn_at = NOW(), updated_at = NOW()
    WHERE withdrawn_at IS NULL AND approved_by IN (SELECT id FROM profiles WHERE username='headteacher')
    RETURNING id`);
  console.log(`reverted ${res.rowCount} script-approved curriculum items (pre-count ${before.n}); withdrew ${gates.rowCount} approval gates.`);
  const after = await authQueryOne(`SELECT COUNT(*)::int AS n FROM curriculum_items WHERE approval_origin='script' AND approved_at IS NOT NULL`);
  console.log('remaining script approvals:', after.n);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
