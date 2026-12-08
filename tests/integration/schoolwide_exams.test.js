import { authenticateTestUser } from './auth-helper.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

const { CURRENT_SCHOOL_YEAR } = require('../../src/lib/school-year.js');
let fixture = {};
let customExamId;
let curriculumSchemeId;
let curriculumSourceId;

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
  const uploadedBy = await authQueryOne(`SELECT id FROM profiles WHERE username='dev'`);
  const fixtureStamp = Date.now();
  const source = await authQueryOne(
    `INSERT INTO curriculum_sources
      (grade, subject, pdf_path, uploaded_by, status, file_hash, term, year,
       processing_status, processing_progress, source_type, uploaded_by_role)
     VALUES ($1,$2,$3,$4,'approved',$5,1,$6,'completed',100,'school_scheme','developer')
     RETURNING id`,
    [
      fixture.assignment.grade,
      fixture.assignment.subject_name,
      `/uploads/curriculum/exam-fixture-${fixtureStamp}.pdf`,
      uploadedBy.id,
      `exam-fixture-source-${fixtureStamp}`,
      CURRENT_SCHOOL_YEAR
    ]
  );
  curriculumSourceId = source.id;
  const scheme = await authQueryOne(
    `INSERT INTO curriculum_schemes
      (source_id, grade, subject, year, title, file_name, file_hash, version, status, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,1,'active',$8) RETURNING id`,
    [
      source.id,
      fixture.assignment.grade,
      fixture.assignment.subject_name,
      CURRENT_SCHOOL_YEAR,
      `Exam access fixture ${fixtureStamp}`,
      `exam-fixture-${fixtureStamp}.csv`,
      `exam-fixture-scheme-${fixtureStamp}`,
      uploadedBy.id
    ]
  );
  curriculumSchemeId = scheme.id;
  fixture.exam = await authQueryOne(
    `INSERT INTO exams (name, term, year, status, max_marks, created_by)
     VALUES ($1, 3, $2, 'closed', 100, (SELECT id FROM profiles WHERE username='headteacher'))
     RETURNING id`,
    [`School-wide exam fixture ${Date.now()}`, CURRENT_SCHOOL_YEAR]
  );
});

afterAll(async () => {
  if (curriculumSchemeId) {
    await authQuery(`DELETE FROM curriculum_schemes WHERE id=$1`, [curriculumSchemeId]);
  }
  if (curriculumSourceId) {
    await authQuery(`DELETE FROM curriculum_sources WHERE id=$1`, [curriculumSourceId]);
  }
  if (customExamId) {
    await authQuery(`DELETE FROM marks WHERE exam_id=$1`, [customExamId]);
    await authQuery(`DELETE FROM audit_log WHERE record_id=$1`, [customExamId]);
    await authQuery(`DELETE FROM exams WHERE id=$1`, [customExamId]);
  }
  if (fixture.exam?.id) {
    await authQuery(`DELETE FROM marks WHERE exam_id=$1`, [fixture.exam.id]);
    await authQuery(`DELETE FROM audit_log WHERE record_id=$1`, [fixture.exam.id]);
    await authQuery(`DELETE FROM exams WHERE id=$1`, [fixture.exam.id]);
  }
});

describe('School-wide exam access', () => {
  it('lets academic leaders view all exam classes and edit marks across the school', async () => {
    for (const username of ['headteacher', 'deputy', 'director']) {
      const leader = await loginAs(username);
      const list = await leader.get('/exams');
      expect(list.status, `${username} exams`).toBe(200);
      expect(list.text).toContain('School-wide exam fixture');
      expect(list.text).toContain('/overview');

      const overview = await leader.get(`/exams/${fixture.exam.id}/overview`);
      expect(overview.status, `${username} overview`).toBe(200);
      expect(overview.text).toContain('Subject marks editor');
      expect(overview.text).toContain('Edit examination');

      expect((await leader.get(`/exams/${fixture.exam.id}/edit`)).status, `${username} edit form`).toBe(200);
      const marks = await leader.get(`/exams/${fixture.exam.id}/marks/${fixture.assignment.class_id}/${fixture.assignment.subject_id}`);
      expect(marks.status, `${username} marks: ${marks.text.slice(0, 240)}`).toBe(200);
      expect(marks.text).toContain(fixture.assignment.subject_name);
      expect(marks.text).toContain(`value="${fixture.assignment.class_id}"`);
      expect(marks.text).toContain(`value="${fixture.assignment.subject_id}" data-class-id="${fixture.assignment.class_id}"`);
      if (['headteacher', 'deputy', 'director'].includes(username)) {
        const allClasses = (await authQuery('SELECT id FROM classes')).rows;
        for (const klass of allClasses) {
          expect(marks.text, `${username} class ${klass.id}`).toContain(`option value="${klass.id}"`);
        }
      }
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

  it('creates and displays a named custom assessment type', async () => {
    const headTeacher = await loginAs('headteacher');
    const stageLabel = `Mock assessment ${Date.now()}`;
    const response = await headTeacher.post('/exams/new').type('form').send({
      name: `Custom assessment fixture ${Date.now()}`,
      term: '1',
      year: String(CURRENT_SCHOOL_YEAR),
      assessment_stage: 'custom',
      assessment_stage_label: stageLabel,
      max_marks: '100'
    });
    expect(response.status).toBe(302);

    const saved = await authQueryOne(
      `SELECT id, assessment_stage, assessment_stage_label FROM exams WHERE assessment_stage_label=$1`,
      [stageLabel]
    );
    customExamId = saved.id;
    expect(saved).toMatchObject({ assessment_stage: 'custom', assessment_stage_label: stageLabel });

    const director = await loginAs('director');
    const list = await director.get('/exams');
    expect(list.status).toBe(200);
    expect(list.text).toContain(stageLabel);

    const edit = await headTeacher.get(`/exams/${customExamId}/edit`);
    expect(edit.status).toBe(200);
    expect(edit.text).toContain(`value="${stageLabel}"`);
  });
});
