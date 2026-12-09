import { authenticateTestUser } from './auth-helper.js';
/** Completed Curriculum Assistant lessons appear in scoped records of work. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

let classId, subjectId, teacherId, grade, subject, developerId, sourceId, schemeId;
const lessonIds = [];
beforeAll(async () => {
  const teacher = await authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`);
  const developer = await authQueryOne(`SELECT id FROM profiles WHERE username='dev'`);
  teacherId = teacher.id;
  const assignment = await authQueryOne(
    `SELECT assignment.class_id, assignment.subject_id, class.grade, subject.name AS subject_name
     FROM class_subjects assignment
     JOIN classes class ON class.id=assignment.class_id
     JOIN subjects subject ON subject.id=assignment.subject_id
     WHERE assignment.teacher_id=$1 ORDER BY class.grade LIMIT 1`, [teacherId]
  );
  classId = assignment.class_id;
  subjectId = assignment.subject_id;
  grade = assignment.grade;
  subject = assignment.subject_name;
  developerId = developer.id;
  const stamp = Date.now();
  sourceId = (await authQueryOne(
    `INSERT INTO curriculum_sources
      (grade, subject, pdf_path, uploaded_by, status, file_hash, term, year,
       processing_status, processing_progress, source_type, uploaded_by_role)
     VALUES ($1,$2,$3,$4,'approved',$5,1,2098,'completed',100,'school_scheme','developer')
     RETURNING id`,
    [grade, subject, `/uploads/curriculum/records-${stamp}.pdf`, developerId, `records-source-${stamp}`]
  )).id;
  schemeId = (await authQueryOne(
    `INSERT INTO curriculum_schemes
      (source_id, grade, subject, year, title, file_name, file_hash, version, status, uploaded_by)
     VALUES ($1,$2,$3,2098,$4,'records.csv',$5,1,'active',$6) RETURNING id`,
    [sourceId, grade, subject, `Records fixture ${stamp}`, `records-scheme-${stamp}`, developerId]
  )).id;
  for (const [index, marker] of ['Record marker completed', 'Record marker incomplete'].entries()) {
    const lessonId = `G${grade}-RECORD-T1-W01-L${index + 1}-${stamp}`;
    lessonIds.push(lessonId);
    await authQuery(
      `INSERT INTO curriculum_lessons
       (scheme_id, lesson_id, term, year, week, lesson_no, lesson_type, strand, sub_strand,
        outcomes, key_questions, competencies, values_text, learning_experiences, resources,
        assessment, source_text)
       VALUES ($1,$2,1,2098,1,$3,'teaching','Record strand','Record sub-strand',
               $4,'Question','Communication','Responsibility','Learning activity',
               'Resources','Assessment','Record source')`,
      [schemeId, lessonId, index + 1, marker]
    );
  }
});
afterAll(async () => {
  if (schemeId) {
    await authQuery(`DELETE FROM curriculum_lesson_completions WHERE scheme_id=$1`, [schemeId]);
    await authQuery(`DELETE FROM curriculum_lessons WHERE scheme_id=$1`, [schemeId]);
    await authQuery(`DELETE FROM curriculum_schemes WHERE id=$1`, [schemeId]);
  }
  if (sourceId) await authQuery(`DELETE FROM curriculum_sources WHERE id=$1`, [sourceId]);
});

describe('Records of work', () => {
  it('shows completed Curriculum Assistant lessons and hides incomplete lessons', async () => {
    const agent = await loginAs('teacher');
    const completion = await agent.post(`/curriculum/assistant/${schemeId}/lessons/${lessonIds[0]}/complete`);
    expect(completion.status).toBe(302);
    const url = `/lesson-plans/records?class_id=${classId}&subject_id=${subjectId}&year=2098`;
    const page = await agent.get(url);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Record marker completed');
    expect(page.text).not.toContain('Record marker incomplete');
  });
});
