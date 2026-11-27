import { authenticateTestUser } from './auth-helper.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

const { CURRENT_SCHOOL_YEAR } = require('../../src/lib/school-year.js');
let fixture = {};

async function loginAs(username) {
  return authenticateTestUser(username, 'password');
}

beforeAll(async () => {
  fixture.assignment = await authQueryOne(
    `SELECT assignment.class_id, assignment.subject_id,
            c.name AS class_name, c.grade, s.name AS subject_name
     FROM class_subjects assignment
     JOIN classes c ON c.id = assignment.class_id
     JOIN subjects s ON s.id = assignment.subject_id
     ORDER BY assignment.created_at
     LIMIT 1`
  );
  fixture.exam = await authQueryOne(
    `INSERT INTO exams (name, term, year, status, max_marks, created_by)
     VALUES ($1, 3, $2, 'closed', 100, (SELECT id FROM profiles WHERE username='headteacher'))
     RETURNING id`,
    [`School-wide exam fixture ${Date.now()}`, CURRENT_SCHOOL_YEAR]
  );
});

afterAll(async () => {
  if (fixture.exam?.id) {
    await authQuery(`DELETE FROM marks WHERE exam_id=$1`, [fixture.exam.id]);
    await authQuery(`DELETE FROM audit_log WHERE record_id=$1`, [fixture.exam.id]);
    await authQuery(`DELETE FROM exams WHERE id=$1`, [fixture.exam.id]);
  }
});

describe('School-wide exam access', () => {
  it('lets academic leaders view all exam classes and edit marks across the school', async () => {
    for (const username of ['headteacher', 'deputy', 'seniorteacher']) {
      const leader = await loginAs(username);
      const list = await leader.get('/exams');
      expect(list.status, `${username} exams`).toBe(200);
      expect(list.text).toContain('School-wide exam fixture');
      expect(list.text).toContain('/overview');
      expect(list.text).toContain(`${fixture.assignment.class_id}|${fixture.assignment.subject_id}`);
      expect(list.text).toContain(fixture.assignment.subject_name);

      const overview = await leader.get(`/exams/${fixture.exam.id}/overview`);
      expect(overview.status, `${username} overview`).toBe(200);
      expect(overview.text).toContain('Subject marks editor');
      expect(overview.text).toContain('Edit examination');

      expect((await leader.get(`/exams/${fixture.exam.id}/edit`)).status, `${username} edit form`).toBe(200);
      const marks = await leader.get(`/exams/${fixture.exam.id}/marks/${fixture.assignment.class_id}/${fixture.assignment.subject_id}`);
      expect(marks.status).toBe(200);
      expect(marks.text).toContain(fixture.assignment.subject_name);
      expect((await leader.get(`/exams/${fixture.exam.id}/import?class_id=${fixture.assignment.class_id}&subject_id=${fixture.assignment.subject_id}`)).status)
        .toBe(200);
      expect((await leader.get(`/exams/${fixture.exam.id}/results/${fixture.assignment.class_id}`)).status)
        .toBe(200);

      const gradeOverview = await leader.get(`/exams/grade/${fixture.assignment.grade}`);
      expect(gradeOverview.status).toBe(200);
      expect(gradeOverview.text).toContain('Grade exam results');
      expect(gradeOverview.text).toContain('School-wide exam fixture');
      expect(gradeOverview.text).toContain(fixture.assignment.subject_name);
      expect(gradeOverview.text).toContain(`/exams/${fixture.exam.id}/results/${fixture.assignment.class_id}`);
    }
  });

  it('allows the Senior Teacher to update an exam and records the change', async () => {
    const senior = await loginAs('seniorteacher');
    const response = await senior.post(`/exams/${fixture.exam.id}/edit`).type('form').send({
      name: 'Updated School-wide exam fixture',
      term: '2',
      year: '2099',
      max_marks: '100',
      status: 'active'
    });
    expect(response.status).toBe(302);
    const updated = await authQueryOne(`SELECT name, term, status FROM exams WHERE id=$1`, [fixture.exam.id]);
    expect(updated).toEqual({ name: 'Updated School-wide exam fixture', term: 2, status: 'active' });
  });
});
