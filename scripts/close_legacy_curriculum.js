const { pool, transaction, authQueryOne, runWithSecurityContext } = require('../src/db/connection');

async function main() {
  const actor = await authQueryOne(`SELECT id FROM profiles WHERE role = 'head_teacher' AND status = 'active' ORDER BY created_at LIMIT 1`);
  if (!actor) throw new Error('No active Head Teacher account was found; no records changed.');
  return runWithSecurityContext({ id: actor.id, role: 'head_teacher' }, async () => {
  const report = await transaction(async (client) => {
    const approvalResult = await client.query(
      `SELECT * FROM curriculum_approvals
       WHERE grade = 4 AND LOWER(subject) = LOWER($1) AND withdrawn_at IS NULL
       FOR UPDATE`,
      ['Agriculture and Nutrition']
    );
    const approval = approvalResult.rows[0];
    if (!approval) throw new Error('No active Grade 4 Agriculture and Nutrition approval was found.');

    const itemsResult = await client.query(
      `SELECT id, item_type, item_text, source_page FROM curriculum_items
       WHERE grade = 4 AND LOWER(subject) = LOWER($1) AND superseded_at IS NULL
       ORDER BY item_type, source_page, item_text FOR UPDATE`,
      ['Agriculture and Nutrition']
    );
    if (itemsResult.rowCount !== 41) {
      throw new Error(`Expected exactly 41 legacy curriculum items, found ${itemsResult.rowCount}; no records changed.`);
    }
    const ids = itemsResult.rows.map((item) => item.id);
    const dependentRows = {};
    for (const [table, column] of [['ratings', 'sub_strand_id'], ['coverage_entries', 'sub_strand_id'], ['scheme_weeks', 'sub_strand_id'], ['lesson_plans', 'sub_strand_id']]) {
      const result = await client.query(
        `SELECT id FROM ${table} WHERE ${column} = ANY($1::uuid[]) ORDER BY id`, [ids]
      );
      dependentRows[table] = result.rows.map((row) => row.id);
    }
    const schemes = await client.query(
      `SELECT s.id FROM schemes s
       JOIN classes c ON c.id = s.class_id
       JOIN subjects sub ON sub.id = s.subject_id
       WHERE c.grade = 4 AND LOWER(sub.name) = LOWER($1) ORDER BY s.id`,
      ['Agriculture and Nutrition']
    );
    dependentRows.schemes = schemes.rows.map((row) => row.id);

    const withdrawnAt = new Date().toISOString();
    await client.query(
      `UPDATE curriculum_approvals SET withdrawn_at = $1, updated_at = $1 WHERE id = $2`,
      [withdrawnAt, approval.id]
    );
    await client.query(
      `UPDATE curriculum_items SET superseded_at = $1, updated_at = $1 WHERE id = ANY($2::uuid[])`,
      [withdrawnAt, ids]
    );
    await client.query(
      `INSERT INTO audit_log (actor_id, action, table_name, record_id, before_data, after_data)
       VALUES ($1, 'withdraw_legacy_approval', 'curriculum_approvals', $2, $3, $4)`,
      [actor.id, approval.id, JSON.stringify({ withdrawn_at: null, items_superseded: 0 }), JSON.stringify({ withdrawn_at: withdrawnAt, items_superseded: ids.length, dependent_rows: dependentRows })]
    );
    return { approval_id: approval.id, items: itemsResult.rows, dependents: dependentRows, withdrawn_at: withdrawnAt };
  });
  console.log(JSON.stringify(report, null, 2));
  });
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(async () => {
  await pool.end();
});
