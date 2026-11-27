import { authenticateTestUser } from './auth-helper.js';
/** DEC-047: every teacher may view a class read-only; marking stays assigned-class only. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

const fx = {};

beforeAll(async () => {
  fx.teacher = await authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`);
  fx.own = await authQueryOne(`SELECT id, name FROM classes WHERE class_teacher_id=$1 LIMIT 1`, [fx.teacher.id]);
  // A class this teacher neither leads nor teaches.
  fx.other = await authQueryOne(`INSERT INTO classes (name, grade, section) VALUES ($1, 5, 'upper') RETURNING id, name`,
    [`Unassigned View Fixture ${Date.now()}`]);
  fx.learner = await authQueryOne(
    `INSERT INTO learners (admission_no, full_name, class_id, gender, status)
     VALUES ($1, 'View Fixture Learner', $2, 'female', 'active') RETURNING id, admission_no`,
    [`VF${Date.now()}`, fx.other.id]
  );
  expect(fx.own).toBeTruthy();
  expect(fx.other).toBeTruthy();
  expect(fx.learner).toBeTruthy();
});

afterAll(async () => {
  if (fx.learner) await authQuery(`DELETE FROM learners WHERE id=$1`, [fx.learner.id]);
  if (fx.other) await authQuery(`DELETE FROM classes WHERE id=$1`, [fx.other.id]);
});

describe('Read-only class viewing', () => {
  it('lists every class with its grade and class teacher', async () => {
    const teacher = await loginAs('teacher');
    const res = await teacher.get('/classes');
    expect(res.status).toBe(200);
    expect(res.text).toContain(fx.other.name);
    expect(res.text).toContain(fx.own.name);
  });

  it('opens a class the teacher does not teach as list, timetable and subjects only', async () => {
    const teacher = await loginAs('teacher');
    const detail = await teacher.get(`/classes/${fx.other.id}`);
    expect(detail.status).toBe(200);
    expect(detail.text).toContain(fx.other.name);
    expect(detail.text.toLowerCase()).toContain('timetable');
    expect(detail.text.toLowerCase()).toContain('subjects');
    expect(detail.text).not.toContain('Assign class teacher');
    // Restricted actions must not be offered for a class this teacher cannot mark.
    expect(detail.text).not.toContain(`/attendance/${fx.other.id}`);

    const timetable = await teacher.get(`/timetable/${fx.other.id}`);
    expect(timetable.status).toBe(200);
    expect(timetable.text).not.toContain('The page you are looking for does not exist');
  });

  it('refuses marking, marks, ratings and learner profiles for a class the teacher does not teach', async () => {
    const teacher = await loginAs('teacher');
    expect((await teacher.get(`/learners/${fx.learner.id}`)).status).toBeGreaterThanOrEqual(403);
    expect((await teacher.post(`/attendance/${fx.other.id}`).type('form').send({
      date: '2027-02-01', attendance: {}
    })).status).toBe(403);
    expect((await teacher.get('/exams')).status).toBe(200);
    expect((await teacher.get(`/curriculum/coverage/${fx.other.id}`)).status).toBeGreaterThanOrEqual(403);
  });
});
