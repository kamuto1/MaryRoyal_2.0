import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import ExcelJS from 'exceljs';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

const workbook = async (rows) => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Marks');
  sheet.columns = Object.keys(rows[0] || {}).map(key => ({ header: key, key }));
  sheet.addRows(rows);
  return Buffer.from(await book.xlsx.writeBuffer());
};

describe('Marks import transaction and assignment boundaries', () => {
  let agent;
  let exam;
  let assignment;
  let unassignedSubject;
  let learners;
  let jobIds = [];

  beforeAll(async () => {
    assignment = await authQueryOne(
      `SELECT cs.class_id, cs.subject_id, cs.teacher_id
       FROM class_subjects cs JOIN profiles p ON p.id=cs.teacher_id
       WHERE p.username='teacher' ORDER BY cs.created_at LIMIT 1`
    );
    if (!assignment) throw new Error('Seeded teacher assignment is missing.');
    exam = await authQueryOne(
      `INSERT INTO exams (name,term,year,status,max_marks,created_by)
       VALUES ('Automated marks import fixture',3,2099,'active',100,$1) RETURNING id,max_marks`,
      [assignment.teacher_id]
    );
    unassignedSubject = await authQueryOne(
      `INSERT INTO subjects (name,code) VALUES ('RLS Import Fixture','RLS-IMPORT') RETURNING id`
    );
    learners = (await authQuery(
      `SELECT l.id,l.admission_no,l.full_name FROM learners l
       WHERE l.class_id=$1 AND l.status='active'
       AND NOT EXISTS (SELECT 1 FROM marks m WHERE m.exam_id=$2 AND m.learner_id=l.id AND m.subject_id=$3)
       ORDER BY l.admission_no LIMIT 2`, [assignment.class_id, exam.id, assignment.subject_id]
    )).rows;
    if (learners.length < 2) throw new Error('Two unmarked learners are required for the import fixture.');

    agent = request.agent(app);
    await agent.get('/login');
    const login = await agent.post('/login').type('form').send({
      username: 'teacher', password: 'password', login_intent: 'manual'
    });
    if (!login.headers['set-cookie']?.length) throw new Error('Could not establish the seeded teacher session.');
  });

  afterAll(async () => {
    if (jobIds.length) await authQuery(`DELETE FROM import_jobs WHERE id = ANY($1::uuid[])`, [jobIds]);
    await authQuery(
      `DELETE FROM marks WHERE exam_id=$1 AND subject_id=$2 AND learner_id = ANY($3::uuid[])`,
      [exam?.id, assignment?.subject_id, learners?.map((learner) => learner.id) || []]
    );
    if (exam?.id) await authQuery(`DELETE FROM exams WHERE id=$1`, [exam.id]);
    if (unassignedSubject?.id) await authQuery(`DELETE FROM subjects WHERE id=$1`, [unassignedSubject.id]);
    await authQuery(`DELETE FROM classes WHERE name='Import Boundary Fixture'`);
  });

  async function upload(rows, target = assignment) {
    const res = await agent.post(`/exams/${exam.id}/import`)
      .field('class_id', target.class_id)
      .field('subject_id', target.subject_id)
      .attach('excel_file', await workbook(rows), { filename: 'marks.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const match = res.text.match(/\/exams\/[^/]+\/import\/([0-9a-f-]+)\/confirm/);
    if (match) jobIds.push(match[1]);
    return { res, jobId: match?.[1] };
  }

  it('keeps marks unsaved until invalid rows are corrected in the live preview', async () => {
    const { res, jobId } = await upload([
      { 'Admission No': learners[0].admission_no, 'Learner Name': learners[0].full_name, Score: 72 },
      { 'Admission No': 'NOT-IN-CLASS', 'Learner Name': 'Invalid fixture', Score: 70 }
    ]);
    expect(res.status).toBe(200);
    expect(res.text).toContain('Invalid');
    expect(jobId).toBeTruthy();
    const confirm = await agent.post(`/exams/${exam.id}/import/${jobId}/confirm`);
    expect(confirm.status).toBe(422);
    const saved = await authQueryOne(`SELECT id FROM marks WHERE exam_id=$1 AND learner_id=$2 AND subject_id=$3`, [exam.id, learners[0].id, assignment.subject_id]);
    expect(saved).toBeNull();

    const corrected = await agent.post(`/exams/${exam.id}/import/${jobId}/confirm`).type('form').send({
      admission_no_3: learners[1].admission_no,
      score_3: '70'
    });
    expect(corrected.status).toBe(302);
    const correctedMark = await authQueryOne(
      `SELECT score FROM marks WHERE exam_id=$1 AND learner_id=$2 AND subject_id=$3`,
      [exam.id, learners[1].id, assignment.subject_id]
    );
    expect(Number(correctedMark.score)).toBe(70);
  });

  it('saves a clean file completely and a re-import creates no duplicate marks', async () => {
    const rows = learners.map((learner, i) => ({ 'Admission No': learner.admission_no, 'Learner Name': learner.full_name, Score: 70 + i }));
    const first = await upload(rows);
    expect(first.res.status).toBe(200);
    expect(first.jobId).toBeTruthy();
    expect((await agent.post(`/exams/${exam.id}/import/${first.jobId}/confirm`)).status).toBe(302);

    const second = await upload(rows);
    expect(second.res.status).toBe(200);
    expect((await agent.post(`/exams/${exam.id}/import/${second.jobId}/confirm`)).status).toBe(302);
    const saved = await authQuery(
      `SELECT learner_id FROM marks WHERE exam_id=$1 AND subject_id=$2 AND learner_id=ANY($3::uuid[])`,
      [exam.id, assignment.subject_id, learners.map((learner) => learner.id)]
    );
    expect(saved.rows.map((row) => row.learner_id).sort()).toEqual(learners.map((learner) => learner.id).sort());
    expect(saved.rowCount).toBe(learners.length);
  });

  it('rejects a subject not assigned to the selected class', async () => {
    const res = await agent.post(`/exams/${exam.id}/import`).field('class_id', assignment.class_id).field('subject_id', unassignedSubject.id);
    expect(res.status).toBe(400);
    expect(res.text).toContain('subject is not assigned');
  });

  it('rejects a teacher import for a class they do not teach', async () => {
    const other = await authQueryOne(
      `INSERT INTO classes (name, grade) VALUES ('Import Boundary Fixture', 9) RETURNING id`
    );
    const res = await agent.post(`/exams/${exam.id}/import`)
      .field('class_id', other.id).field('subject_id', assignment.subject_id);
    expect([403, 404]).toContain(res.status);
  });

  it('flags duplicate admission number within one file', async () => {
    const { res, jobId } = await upload([
      { 'Admission No': learners[0].admission_no, 'Learner Name': learners[0].full_name, Score: 75 },
      { 'Admission No': learners[0].admission_no, 'Learner Name': learners[0].full_name, Score: 80 }
    ]);
    expect(res.status).toBe(200);
    expect(res.text).toContain('Duplicate admission number');
    expect(jobId).toBeTruthy();
    const confirm = await agent.post(`/exams/${exam.id}/import/${jobId}/confirm`);
    expect(confirm.status).toBe(422);
  });

  it('refuses a second confirmation of the same import job', async () => {
    const rows = [{ 'Admission No': learners[0].admission_no, 'Learner Name': learners[0].full_name, Score: 88 }];
    const { res, jobId } = await upload(rows);
    expect(res.status).toBe(200);
    expect(jobId).toBeTruthy();

    const firstConfirm = await agent.post(`/exams/${exam.id}/import/${jobId}/confirm`);
    expect(firstConfirm.status).toBe(302);

    const secondConfirm = await agent.post(`/exams/${exam.id}/import/${jobId}/confirm`);
    expect(secondConfirm.status).toBe(409);
    expect(secondConfirm.text).toContain('already been saved');
  });
});
