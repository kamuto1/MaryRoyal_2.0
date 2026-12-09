import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { createRequire } from 'node:module';
import { authQuery, authQueryOne } from '../../src/db/connection';
import { authenticateTestUser } from './auth-helper.js';

const require = createRequire(import.meta.url);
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
  let curriculumSource;
  let curriculumScheme;
  let learners;
  let jobIds = [];

  beforeAll(async () => {
    assignment = await authQueryOne(
      `SELECT cs.class_id, cs.subject_id, cs.teacher_id, c.grade, s.name AS subject_name
       FROM class_subjects cs
       JOIN profiles p ON p.id=cs.teacher_id
       JOIN classes c ON c.id=cs.class_id
       JOIN subjects s ON s.id=cs.subject_id
       WHERE p.username='teacher' ORDER BY cs.created_at LIMIT 1`
    );
    if (!assignment) throw new Error('Seeded teacher assignment is missing.');
    const developer = await authQueryOne(`SELECT id FROM profiles WHERE username='dev'`);
    curriculumSource = await authQueryOne(
      `INSERT INTO curriculum_sources
        (grade, subject, pdf_path, uploaded_by, status, file_hash, term, year,
         processing_status, processing_progress, source_type, uploaded_by_role)
       VALUES ($1,$2,$3,$4,'approved',$5,1,2099,'completed',100,'school_scheme','developer')
       RETURNING id`,
      [assignment.grade, assignment.subject_name, `/uploads/curriculum/marks-import-${Date.now()}.pdf`,
        developer.id, `marks-import-source-${Date.now()}`]
    );
    curriculumScheme = await authQueryOne(
      `INSERT INTO curriculum_schemes
        (source_id, grade, subject, year, title, file_name, file_hash, version, status, uploaded_by)
       VALUES ($1,$2,$3,2099,$4,$5,$6,1,'active',$7) RETURNING id`,
      [curriculumSource.id, assignment.grade, assignment.subject_name, 'Marks import test fixture',
        'marks-import-fixture.csv', `marks-import-scheme-${Date.now()}`, developer.id]
    );
    exam = await authQueryOne(
      `INSERT INTO exams (name,term,year,status,max_marks,created_by)
       VALUES ('Automated marks import fixture',3,$2,'active',100,$1) RETURNING id,max_marks`,
      [assignment.teacher_id, 2099]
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

    agent = await authenticateTestUser('teacher');
  });

  afterAll(async () => {
    if (jobIds.length) await authQuery(`DELETE FROM import_jobs WHERE id = ANY($1::uuid[])`, [jobIds]);
    await authQuery(
      `DELETE FROM marks WHERE exam_id=$1 AND subject_id=$2 AND learner_id = ANY($3::uuid[])`,
      [exam?.id, assignment?.subject_id, learners?.map((learner) => learner.id) || []]
    );
    if (exam?.id) await authQuery(`DELETE FROM exams WHERE id=$1`, [exam.id]);
    if (unassignedSubject?.id) await authQuery(`DELETE FROM subjects WHERE id=$1`, [unassignedSubject.id]);
    if (curriculumScheme?.id) await authQuery(`DELETE FROM curriculum_schemes WHERE id=$1`, [curriculumScheme.id]);
    if (curriculumSource?.id) await authQuery(`DELETE FROM curriculum_sources WHERE id=$1`, [curriculumSource.id]);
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
    expect(res.status, `${res.headers.location || ''} ${res.text.slice(0, 160)}`).toBe(200);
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
    expect(first.res.status, `${first.res.headers.location || ''} ${first.res.text.slice(0, 160)}`).toBe(200);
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
    expect(res.status, `${res.headers.location || ''} ${res.text.slice(0, 160)}`).toBe(403);
    expect(res.text).toContain('selected class curriculum');
  });

  it('rejects a teacher import for a class they do not teach', async () => {
    const other = await authQueryOne(
      `SELECT c.id FROM classes c
       WHERE c.id <> $1
         AND NOT EXISTS (
           SELECT 1 FROM class_subjects assignment
           WHERE assignment.teacher_id=$2 AND assignment.class_id=c.id
         )
       ORDER BY c.name LIMIT 1`,
      [assignment.class_id, assignment.teacher_id]
    );
    if (!other) throw new Error('An unassigned class is required for the import boundary fixture.');
    const res = await agent.post(`/exams/${exam.id}/import`)
      .field('class_id', other.id).field('subject_id', assignment.subject_id);
    expect([403, 404]).toContain(res.status);
  });

  it('flags duplicate admission number within one file', async () => {
    const { res, jobId } = await upload([
      { 'Admission No': learners[0].admission_no, 'Learner Name': learners[0].full_name, Score: 75 },
      { 'Admission No': learners[0].admission_no, 'Learner Name': learners[0].full_name, Score: 80 }
    ]);
    expect(res.status, `${res.headers.location || ''} ${res.text.slice(0, 160)}`).toBe(200);
    expect(res.text).toContain('Duplicate admission number');
    expect(jobId).toBeTruthy();
    const confirm = await agent.post(`/exams/${exam.id}/import/${jobId}/confirm`);
    expect(confirm.status).toBe(422);
  });

  it('refuses a second confirmation of the same import job', async () => {
    const rows = [{ 'Admission No': learners[0].admission_no, 'Learner Name': learners[0].full_name, Score: 88 }];
    const { res, jobId } = await upload(rows);
    expect(res.status, `${res.headers.location || ''} ${res.text.slice(0, 160)}`).toBe(200);
    expect(jobId).toBeTruthy();

    const firstConfirm = await agent.post(`/exams/${exam.id}/import/${jobId}/confirm`);
    expect(firstConfirm.status).toBe(302);

    const secondConfirm = await agent.post(`/exams/${exam.id}/import/${jobId}/confirm`);
    expect(secondConfirm.status).toBe(409);
    expect(secondConfirm.text).toContain('already been saved');
  });
});
