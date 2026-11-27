import { authenticateTestUser } from './auth-helper.js';
/** DEC-056: records of work come only from approved, non-archived plans. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

let classId, subjectId, teacherId;
const ids = [];
beforeAll(async () => {
  const teacher = await authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`);
  teacherId = teacher.id;
  const assignment = await authQueryOne(
    `SELECT class_id, subject_id FROM class_subjects WHERE teacher_id=$1 LIMIT 1`, [teacherId]
  );
  classId = assignment.class_id;
  subjectId = assignment.subject_id;
  for (const status of ['draft', 'approved']) {
    const plan = await authQueryOne(
      `INSERT INTO lesson_plans (teacher_id, class_id, subject_id, plan_date, status, objectives)
       VALUES ($1,$2,$3,CURRENT_DATE,$4,$5) RETURNING id`,
      [teacherId, classId, subjectId, status, `Record marker ${status}`]
    );
    ids.push(plan.id);
  }
});
afterAll(async () => {
  for (const id of ids) await authQuery(`DELETE FROM lesson_plans WHERE id=$1`, [id]);
});

describe('Records of work', () => {
  it('shows only approved plans and hides archived ones', async () => {
    const agent = await loginAs('teacher');
    const url = `/lesson-plans/records?class_id=${classId}&subject_id=${subjectId}`;
    const page = await agent.get(url);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Record marker approved');
    expect(page.text).not.toContain('Record marker draft');

    await authQuery(`UPDATE lesson_plans SET archived=TRUE, archived_at=NOW(), archived_reason='test' WHERE objectives='Record marker approved'`);
    const after = await agent.get(url);
    expect(after.text).not.toContain('Record marker approved');
  });
});
