import { authenticateTestUser } from './auth-helper.js';
/**
 * Outcome tests for the attendance editing rules:
 * class teachers may re-edit a submitted register until confirmation,
 * subject teachers are refused, and manager amendments require a reason.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

const TEST_DATE = '2099-03-07';
const DIRECTOR_TEST_DATE = '2099-03-08';
const AUTO_PRESENT_TEST_DATE = '2099-03-09';
const ZERO_TAP_TEST_DATE = '2099-03-10';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

async function learnerStatuses() {
  const rows = await authQuery(
    `SELECT id FROM learners WHERE class_id = $1 AND status = 'active' ORDER BY admission_no`,
    [fx.class.id]
  );
  return rows.rows.map(r => [r.id, 'present']);
}

let fx = {};

beforeAll(async () => {
  fx.teacher = await authQueryOne(
    `SELECT p.id, p.username, p.full_name FROM profiles p WHERE p.username = 'teacher'`
  );
  fx.deputy = await authQueryOne(`SELECT id, username, full_name FROM profiles WHERE username = 'deputy'`);
  fx.class = await authQueryOne(`SELECT id, name FROM classes WHERE class_teacher_id = $1 LIMIT 1`, [fx.teacher.id]);
  // A teacher who teaches this class but is not the class teacher.
  fx.subjectTeacher = await authQueryOne(
    `SELECT p.id, p.username FROM class_subjects cs
     JOIN profiles p ON p.id = cs.teacher_id
     WHERE cs.class_id = $1 AND p.id <> $2 AND p.role IN ('teacher','senior_teacher')
     LIMIT 1`,
    [fx.class.id, fx.teacher.id]
  );
  expect(fx.subjectTeacher, 'fixture needs a subject teacher for the class').not.toBeNull();
});

afterAll(async () => {
  if (fx.class?.id) {
    for (const date of [TEST_DATE, DIRECTOR_TEST_DATE, AUTO_PRESENT_TEST_DATE, ZERO_TAP_TEST_DATE]) {
      const regs = await authQuery(
        `SELECT id FROM attendance_registers WHERE class_id = $1 AND date = $2`, [fx.class.id, date]
      );
      for (const r of regs.rows) {
        await authQuery(`DELETE FROM attendance_records WHERE register_id = $1`, [r.id]);
        await authQuery(`DELETE FROM attendance_amendments WHERE register_id = $1`, [r.id]);
        await authQuery(`DELETE FROM audit_log WHERE record_id = $1`, [r.id]);
      }
      await authQuery(`DELETE FROM attendance_registers WHERE class_id = $1 AND date = $2`, [fx.class.id, date]);
    }
  }
});

describe('Attendance edit rules', () => {
  it('defaults unmarked learners to present on an editable register', async () => {
    const teacher = await loginAs('teacher');
    const res = await teacher.get(`/attendance/${fx.class.id}?date=${AUTO_PRESENT_TEST_DATE}`);
    expect(res.status).toBe(200);

    const learners = await authQuery(
      `SELECT id FROM learners WHERE class_id = $1 AND status = 'active'`, [fx.class.id]
    );
    expect(learners.rows.length).toBeGreaterThan(0);
    expect((res.text.match(/name="attendance\[[^"]+\]" id="att_input_[^"]+" value="present"/g) || []).length)
      .toBe(learners.rows.length * 2); // one synchronized input per responsive layout
    expect(res.text).toContain(`id="presentCount">${learners.rows.length}</strong>`);
    expect(res.text).toContain('id="unmarkedCount">0</strong>');
  });

  it('saves a new register with no individual taps and updates the same date on repeat saves', async () => {
    const teacher = await loginAs('teacher');
    const learners = await authQuery(`SELECT id FROM learners WHERE class_id = $1 AND status = 'active' ORDER BY admission_no`, [fx.class.id]);
    const first = await teacher.post(`/attendance/${fx.class.id}`).type('form').send({ date: ZERO_TAP_TEST_DATE });
    expect(first.status).toBe(302);
    let rows = await authQuery(`SELECT ar.status FROM attendance_records ar JOIN attendance_registers r ON r.id = ar.register_id WHERE r.class_id = $1 AND r.date = $2`, [fx.class.id, ZERO_TAP_TEST_DATE]);
    expect(rows.rows).toHaveLength(learners.rows.length);
    expect(rows.rows.every(row => row.status === 'present')).toBe(true);

    const marks = Object.fromEntries(learners.rows.map((learner, index) => [learner.id, index === 0 ? 'absent' : (index === 1 ? 'sick' : 'present')]));
    const second = await teacher.post(`/attendance/${fx.class.id}`).type('form').send({ date: ZERO_TAP_TEST_DATE, attendance: marks });
    expect(second.status).toBe(302);
    rows = await authQuery(`SELECT ar.status FROM attendance_records ar JOIN attendance_registers r ON r.id = ar.register_id WHERE r.class_id = $1 AND r.date = $2`, [fx.class.id, ZERO_TAP_TEST_DATE]);
    expect(rows.rows).toHaveLength(learners.rows.length);
    expect(rows.rows.filter(row => row.status === 'absent')).toHaveLength(1);
    expect(rows.rows.filter(row => row.status === 'sick')).toHaveLength(1);
    expect((await authQuery(`SELECT id FROM attendance_registers WHERE class_id = $1 AND date = $2`, [fx.class.id, ZERO_TAP_TEST_DATE])).rows).toHaveLength(1);
    const reloaded = await teacher.get(`/attendance/${fx.class.id}?date=${ZERO_TAP_TEST_DATE}`);
    expect(reloaded.status).toBe(200);
    expect(reloaded.text).toContain('id="absentCount">1</strong>');
    expect(reloaded.text).toContain('id="sickCount">1</strong>');
  });

  it('class teacher can re-edit a submitted register; audit records old/new status, time and name', async () => {
    const teacher = await loginAs('teacher');
    const first = await teacher.post(`/attendance/${fx.class.id}`).type('form').send({
      date: TEST_DATE,
      attendance: Object.fromEntries(await learnerStatuses())
    });
    expect([302, 200]).toContain(first.status);

    // Edit the submitted (unconfirmed) register again.
    const marks = await learnerStatuses();
    const firstLearner = marks[0][0];
    marks[0][1] = 'absent';
    const second = await teacher.post(`/attendance/${fx.class.id}`).type('form').send({
      date: TEST_DATE,
      attendance: Object.fromEntries(marks)
    });
    expect(second.status).toBe(302);

    const audit = await authQueryOne(
      `SELECT action, before_data, after_data FROM audit_log
       WHERE action = 'EDIT_ATTENDANCE_REGISTER' AND record_id IN (
         SELECT id FROM attendance_registers WHERE class_id = $1 AND date = $2)
       ORDER BY created_at DESC LIMIT 1`,
      [fx.class.id, TEST_DATE]
    );
    expect(audit).not.toBeNull();
    expect(audit.before_data.old_status).toBe('submitted');
    expect(audit.after_data.new_status).toBe('submitted');
    expect(audit.after_data.teacher_name).toBe(fx.teacher.full_name);
    expect(audit.after_data.changed_at).toBeTruthy();
    expect(audit.after_data.marks[firstLearner]).toBe('absent');

    const amendment = await authQueryOne(
      `SELECT action, reason, old_status, new_status FROM attendance_amendments
       WHERE class_id = $1 AND register_date = $2 AND action = 'teacher_edit'
       ORDER BY created_at DESC LIMIT 1`, [fx.class.id, TEST_DATE]
    );
    expect(amendment).not.toBeNull();
    expect(amendment.old_status).toBe('submitted');
    expect(amendment.new_status).toBe('submitted');
  });

  it('shows the editable-after-submission message on screen', async () => {
    const teacher = await loginAs('teacher');
    const res = await teacher.get(`/attendance/${fx.class.id}?date=${TEST_DATE}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('Submitted at');
    expect(res.text).toContain('You can still edit until it is confirmed.');
    expect(res.text).toContain('Save changes');
  });

  it('refuses a subject teacher who does not lead the class (403 names the restriction)', async () => {
    const agent = await loginAs(fx.subjectTeacher.username);
    const res = await agent.post(`/attendance/${fx.class.id}`).type('form').send({
      date: TEST_DATE,
      attendance: Object.fromEntries(await learnerStatuses())
    });
    expect(res.status).toBe(403);
    expect(res.text).toContain('class teacher');
    expect(res.text).toContain('Subject teachers');
  });

  it('the Director can mark, confirm and amend a register', async () => {
    const director = await loginAs('director');
    const view = await director.get(`/attendance/${fx.class.id}?date=${DIRECTOR_TEST_DATE}`);
    expect(view.status).toBe(200);
    expect(view.text).toMatch(/Save (Register|changes)/);
    expect(view.text).toContain('Mark All Present');

    const marked = await director.post(`/attendance/${fx.class.id}`).type('form').send({
      date: DIRECTOR_TEST_DATE, attendance: Object.fromEntries(await learnerStatuses())
    });
    expect(marked.status).toBe(302);

    const confirmed = await director.post(`/attendance/${fx.class.id}/confirm`).type('form').send({ date: DIRECTOR_TEST_DATE });
    expect(confirmed.status).toBe(302);

    const amended = await director.post(`/attendance/${fx.class.id}/amend`).type('form').send({
      date: DIRECTOR_TEST_DATE,
      reason: 'Director verified against the register',
      attendance: Object.fromEntries(await learnerStatuses())
    });
    expect(amended.status).toBe(302);
  });

  it('after confirmation the class teacher is refused and the view is read-only', async () => {
    const deputy = await loginAs('deputy');
    const confirm = await deputy.post(`/attendance/${fx.class.id}/confirm`).type('form').send({ date: TEST_DATE });
    expect(confirm.status).toBe(302);

    const teacher = await loginAs('teacher');
    const res = await teacher.get(`/attendance/${fx.class.id}?date=${TEST_DATE}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('view only');
    expect(res.text).not.toContain('Mark All Present');

    const edit = await teacher.post(`/attendance/${fx.class.id}`).type('form').send({
      date: TEST_DATE,
      attendance: Object.fromEntries(await learnerStatuses())
    });
    expect(edit.status).toBe(302);
    const locked = await teacher.get(edit.headers.location);
    expect(locked.status).toBe(200);
    expect(locked.text).toContain('This date is locked.');
    expect(locked.text).toContain('was not changed');
  });

  it('manager amendment requires a reason and audits it', async () => {
    const deputy = await loginAs('deputy');
    const noReason = await deputy.post(`/attendance/${fx.class.id}/amend`).type('form').send({
      date: TEST_DATE,
      attendance: Object.fromEntries(await learnerStatuses())
    });
    expect(noReason.status).toBe(400);
    expect(noReason.text).toContain('reason is required');

    const marks = await learnerStatuses();
    marks[0][1] = 'present';
    const amended = await deputy.post(`/attendance/${fx.class.id}/amend`).type('form').send({
      date: TEST_DATE,
      reason: 'Verified against signed register',
      attendance: Object.fromEntries(marks)
    });
    expect(amended.status).toBe(302);

    const amendment = await authQueryOne(
      `SELECT action, reason, old_status, new_status, actor_name FROM attendance_amendments
       WHERE class_id = $1 AND register_date = $2 AND action = 'manager_amend'
       ORDER BY created_at DESC LIMIT 1`, [fx.class.id, TEST_DATE]
    );
    expect(amendment).not.toBeNull();
    expect(amendment.reason).toBe('Verified against signed register');
    expect(amendment.old_status).toBe('confirmed');
    expect(amendment.new_status).toBe('confirmed');

    const audit = await authQueryOne(
      `SELECT before_data, after_data FROM audit_log
       WHERE action = 'AMEND_ATTENDANCE_REGISTER' AND record_id IN (
         SELECT id FROM attendance_registers WHERE class_id = $1 AND date = $2)
       ORDER BY created_at DESC LIMIT 1`, [fx.class.id, TEST_DATE]
    );
    expect(audit).not.toBeNull();
    expect(audit.before_data.old_status).toBe('confirmed');
    expect(audit.after_data.reason).toBe('Verified against signed register');
    expect(audit.after_data.teacher_name).toBe(fx.deputy.full_name);
  });

  it('manager register view shows the required reason field', async () => {
    const deputy = await loginAs('deputy');
    const res = await deputy.get(`/attendance/${fx.class.id}?date=${TEST_DATE}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('Reason for amendment');
    expect(res.text).toContain('/amend');
  });
});
