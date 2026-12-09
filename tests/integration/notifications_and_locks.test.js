import { authenticateTestUser } from './auth-helper.js';
/** Outcome tests for red notification badges, locks and privileged pages. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

let fx = {};
beforeAll(async () => {
  fx.teacher = await authQueryOne(`SELECT id, username FROM profiles WHERE username='teacher'`);
  fx.deputy = await authQueryOne(`SELECT id, username FROM profiles WHERE username='deputy'`);
  fx.director = await authQueryOne(`SELECT id, username FROM profiles WHERE username='director'`);
  fx.class = await authQueryOne(`SELECT id FROM classes WHERE class_teacher_id=$1 LIMIT 1`, [fx.teacher.id]);
});

afterAll(async () => {
  if (fx.class?.id) {
    const regs = await authQuery(`SELECT id FROM attendance_registers WHERE class_id=$1 AND date='2099-01-04'`, [fx.class.id]);
    for (const r of regs.rows) await authQuery(`DELETE FROM attendance_records WHERE register_id=$1`, [r.id]);
    await authQuery(`DELETE FROM attendance_registers WHERE class_id=$1 AND date='2099-01-04'`, [fx.class.id]);
  }
  await authQuery(`DELETE FROM user_notifications WHERE message LIKE 'Badge fixture%'`);
  await authQuery(`DELETE FROM audit_log WHERE action IN ('SAVE_ATTENDANCE','CONFIRM_ATTENDANCE_REGISTER') AND created_at > NOW() - INTERVAL '10 minutes'`);
});

describe('Notification badges', () => {
  it('shows a red count badge on the affected navigation section', async () => {
    await authQuery(
      `INSERT INTO user_notifications (user_id, section, message)
       VALUES ($1,'attendance','Badge fixture: register needs confirmation')`, [fx.teacher.id]
    );
    const teacher = await loginAs('teacher');
    const res = await teacher.get('/exams');
    expect(res.status).toBe(200);
    expect(res.text).toContain('nav-badge');
    expect(res.text).toContain('attendance');
  });
});

describe('Confirmed register lock', () => {
  it('cannot be edited after the deputy confirms it', async () => {
    const teacher = await loginAs('teacher');
    const save = await teacher.post(`/attendance/${fx.class.id}`).type('form').send({ date: '2099-01-04' });
    expect([302, 200]).toContain(save.status);

    const deputy = await loginAs('deputy');
    const confirm = await deputy.post(`/attendance/${fx.class.id}/confirm`).type('form').send({ date: '2099-01-04' });
    expect(confirm.status).toBe(302);

    const edit = await teacher.post(`/attendance/${fx.class.id}`).type('form').send({ date: '2099-01-04' });
    expect(edit.status).toBe(403);
    expect(edit.text).toContain('can no longer be edited');

    const view = await teacher.get(`/attendance/${fx.class.id}?date=2099-01-04`);
    expect(view.status).toBe(200);
    expect(view.text).toContain('view only');
    expect(view.text).not.toContain('Mark All Present');
  });
});

describe('Privileged pages', () => {
  it('DEC-045: Director and Head Teacher see diary records; Deputy is refused with no link', async () => {
    for (const username of ['director', 'headteacher']) {
      const agent = await loginAs(username);
      const redirect = await agent.get('/diary/records');
      expect(redirect.status).toBe(302);
      expect(redirect.headers.location).toBe('/diary#records');
      const records = await agent.get('/diary');
      expect(records.status).toBe(200);
      expect(records.text).toContain('Whole-school diary records');
    }
    const deputy = await loginAs('deputy');
    const refused = await deputy.get('/diary/records');
    expect(refused.status).toBe(403);
    expect(refused.text).toContain('Only the Director and Head Teacher');
    expect(refused.text).not.toContain('/diary/records');
    expect(refused.text).not.toContain('Diary records');
  });

  it('a teacher granted record_welfare can open the recording page', async () => {
    const grant = await authQuery(
      `INSERT INTO user_privileges (user_id, privilege, granted_by)
       VALUES ($1,'record_welfare',$2) RETURNING id`, [fx.teacher.id, fx.director.id]
    );
    try {
      const teacher = await loginAs('teacher');
      const res = await teacher.get('/welfare/record');
      expect(res.status).toBe(200);
      expect(res.text).toContain('Record welfare contributions');
    } finally {
      await authQuery(`DELETE FROM user_privileges WHERE id=$1`, [grant.rows[0].id]);
    }
  });
});
