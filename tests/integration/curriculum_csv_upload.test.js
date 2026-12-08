import { authenticateTestUser } from './auth-helper.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { HEADERS, parseCurriculumCsv } = require('../../src/lib/curriculum-csv.js');

const stamp = Date.now();
const subjects = [
  ['ENGL', `CSV Integration English ${stamp}`],
  ['KISW', `CSV Integration Kiswahili ${stamp}`],
  ['IND', `CSV Integration Indigenous Languages ${stamp}`],
  ['MATH', `CSV Integration Mathematics ${stamp}`],
  ['ENV', `CSV Integration Environmental Activities ${stamp}`],
  ['CREA', `CSV Integration Creative Activities ${stamp}`],
  ['CRE', `CSV Integration Religious Education ${stamp}`]
];
const seniorSubject = `CSV Integration Senior Learning Area ${stamp}`;
const directorSubject = `CSV Integration Director Learning Area ${stamp}`;
const subjectNames = subjects.map(([, name]) => name);
const cleanupSubjectNames = [...subjectNames, seniorSubject, directorSubject];
const fileName = `grade-curriculum-${stamp}.csv`;
const revisedFileName = `grade-curriculum-${stamp}-revised.csv`;
const seniorFileName = `senior-grade-curriculum-${stamp}.csv`;
const directorFileName = `director-grade-curriculum-${stamp}.csv`;
let developerId;
let sources = [];
const uploadedPaths = [];

async function loginAs(username) {
  return authenticateTestUser(username, 'password');
}

function curriculumCsv() {
  return [
    'lesson_id,subject,term,year,week,lesson_no,type,strand,sub_strand,outcomes,key_questions,competencies,values,learning_experiences,resources,assessment,source',
    ...subjects.map(([code, subject], index) =>
      `G2-${code}${stamp}-T1-W01-L1,${subject},1,2026,1,1,teaching,Strand,Sub-strand,"Lesson outcome ${index + 1}",Question,Competency,Value,Learning experience,Resource,Assessment,Grade 2 curriculum`
    )
  ].join('\n');
}

function seniorCurriculumCsv() {
  return [
    'lesson_id,subject,term,year,week,lesson_no,type,strand,sub_strand,outcomes,key_questions,competencies,values,learning_experiences,resources,assessment,source',
    `G4-SENIOR${stamp}-T1-W01-L1,${seniorSubject},1,2027,1,1,teaching,Strand,Sub-strand,"Learning outcome",Question,Competency,Value,Learning experience,Resource,Assessment,Grade 4 curriculum`
  ].join('\n');
}

beforeAll(async () => {
  developerId = (await authQueryOne(`SELECT id FROM profiles WHERE username='dev'`)).id;
});

afterAll(async () => {
  const sourceIds = sources.map(source => source.id);
  const schemeIds = sources.map(source => source.scheme_id);
  const auditIds = [...sourceIds, ...schemeIds];
  if (schemeIds.length) {
    await authQuery(`DELETE FROM curriculum_lesson_completions WHERE scheme_id=ANY($1::uuid[])`, [schemeIds]);
    await authQuery(`DELETE FROM curriculum_lessons WHERE scheme_id=ANY($1::uuid[])`, [schemeIds]);
    await authQuery(`DELETE FROM curriculum_schemes WHERE id=ANY($1::uuid[])`, [schemeIds]);
  }
  if (sourceIds.length) {
    await authQuery(`UPDATE curriculum_items SET parent_id=NULL WHERE source_id=ANY($1::uuid[])`, [sourceIds]);
    await authQuery(`DELETE FROM curriculum_items WHERE source_id=ANY($1::uuid[])`, [sourceIds]);
    await authQuery(`DELETE FROM curriculum_chunks WHERE source_id=ANY($1::uuid[])`, [sourceIds]);
    await authQuery(`DELETE FROM curriculum_sources WHERE id=ANY($1::uuid[])`, [sourceIds]);
  }
  await authQuery(`DELETE FROM curriculum_approvals WHERE subject=ANY($1::text[])`, [cleanupSubjectNames]);
  await authQuery(`DELETE FROM subjects WHERE name=ANY($1::text[])`, [cleanupSubjectNames]);
  const notificationPatterns = [
    `%${fileName}%`, `%${revisedFileName}%`, `%${seniorFileName}%`,
    `%${directorFileName}%`,
    ...cleanupSubjectNames.map(name => `%${name}%`)
  ];
  await authQuery(`DELETE FROM user_notifications WHERE message LIKE ANY($1::text[])`, [notificationPatterns]);
  await authQuery(`DELETE FROM audit_log WHERE record_id=ANY($1::uuid[])`, [auditIds]);
  for (const uploadedPath of uploadedPaths) {
    if (fs.existsSync(uploadedPath)) fs.unlinkSync(uploadedPath);
  }
});

describe('Grade-wide curriculum CSV upload', () => {
  it('imports, downloads and revises a grade CSV while preserving academic approval', async () => {
    const developer = await loginAs('dev');
    const blankTemplate = await developer.get('/curriculum/csv-template');
    expect(blankTemplate.status).toBe(200);
    expect(blankTemplate.headers['content-type']).toContain('text/csv');
    expect(blankTemplate.headers['content-disposition']).toContain('curriculum-scheme-template.csv');
    expect(blankTemplate.text).toBe(`${HEADERS.join(',')}\r\n`);

    const upload = await developer.post('/curriculum/upload-scheme')
      .attach('scheme_csv', Buffer.from(curriculumCsv(), 'utf8'), {
        filename: fileName,
        contentType: 'text/csv'
      });

    expect(upload.status).toBe(302);
    expect(upload.headers.location).toContain('uploaded%20for%20academic%20approval');
    expect(upload.headers.location).toContain('grade=2');

    sources = (await authQuery(
      `SELECT source.id, source.subject, source.status, source.pdf_path,
              scheme.id AS scheme_id, scheme.status AS scheme_status,
              scheme.file_name, scheme.year
       FROM curriculum_sources source
       JOIN curriculum_schemes scheme ON scheme.source_id = source.id
       WHERE source.uploaded_by=$1 AND scheme.file_name=$2
       ORDER BY source.subject`,
      [developerId, fileName]
    )).rows;
    expect(sources).toHaveLength(7);
    uploadedPaths.push(path.resolve('uploads', 'curriculum', path.basename(sources[0].pdf_path)));
    expect(sources.every(source => source.status === 'pending')).toBe(true);
    expect(sources.every(source => source.scheme_status === 'pending_approval')).toBe(true);
    expect(new Set(sources.map(source => source.subject))).toEqual(new Set(subjectNames));

    const catalogSubjects = await authQuery(
      `SELECT name FROM subjects WHERE name=ANY($1::text[])`,
      [subjectNames]
    );
    expect(catalogSubjects.rows.map(row => row.name).sort()).toEqual([...subjectNames].sort());
    const classAssignments = await authQuery(
      `SELECT id FROM class_subjects WHERE subject_id=ANY($1::uuid[])`,
      [(await authQuery(`SELECT id FROM subjects WHERE name=ANY($1::text[])`, [subjectNames])).rows.map(row => row.id)]
    );
    expect(classAssignments.rows).toHaveLength(0);

    const gradeExport = await developer.get('/curriculum/grade-csv?grade=2&year=2026');
    expect(gradeExport.status).toBe(200);
    expect(gradeExport.headers['content-type']).toContain('text/csv');
    expect(gradeExport.headers['content-disposition']).toContain('grade-2-curriculum-2026.csv');
    const exportedLessons = parseCurriculumCsv(gradeExport.text);
    expect(exportedLessons.grade).toBe(2);
    expect(exportedLessons.year).toBe(2026);
    expect(exportedLessons.lessons).toHaveLength(subjects.length);
    expect(new Set(exportedLessons.groups.map(group => group.subject))).toEqual(new Set(subjectNames));

    const deputy = await loginAs('deputy');
    const review = await deputy.get(`/curriculum/${sources[0].id}/review`);
    expect(review.status).toBe(200);
    expect(review.text).toContain('Awaiting academic approval');
    expect(review.text).toContain('Lesson outcome');
    expect(review.text).toContain('Approve curriculum');
    expect(review.text).not.toContain('Next subject:');
    expect((await deputy.get(`/curriculum/${sources[0].id}/file`)).headers['content-type']).toContain('text/csv');

    const headTeacher = await loginAs('headteacher');
    const teacher = await loginAs('teacher');
    const pendingItems = await authQueryOne(
      `SELECT COUNT(*) FILTER (WHERE approved_at IS NOT NULL OR approved_by IS NOT NULL)::int AS approved,
              COUNT(*)::int AS total
       FROM curriculum_items WHERE source_id = ANY($1::uuid[])`,
      [sources.map(source => source.id)]
    );
    expect(pendingItems.total).toBeGreaterThan(0);
    expect(pendingItems.approved).toBe(0);
    const beforeApproval = await teacher.get(`/curriculum/assistant?scheme=${sources[0].scheme_id}`);
    expect(beforeApproval.status).toBe(200);
    expect(beforeApproval.text).not.toContain('Lesson outcome');

    const approved = await headTeacher.post(`/curriculum/${sources[0].id}/approve-source`);
    expect(approved.status).toBe(302);
    const activated = await authQueryOne(
      `SELECT scheme.status AS scheme_status, source.status AS source_status
       FROM curriculum_schemes scheme
       JOIN curriculum_sources source ON source.id=scheme.source_id
       WHERE scheme.id=$1`,
      [sources[0].scheme_id]
    );
    expect(activated).toEqual({ scheme_status: 'active', source_status: 'approved' });
    const notification = `Grade 2 ${sources[0].subject} curriculum approved and released to teaching staff.`;
    for (const username of ['dev', 'director', 'headteacher', 'deputy', 'seniorteacher', 'teacher']) {
      const recipient = await authQueryOne(`SELECT id FROM profiles WHERE username=$1`, [username]);
      const received = await authQueryOne(
        `SELECT id FROM user_notifications WHERE user_id=$1 AND message=$2 LIMIT 1`,
        [recipient.id, notification]
      );
      expect(received, username).toBeTruthy();
    }

    const afterApproval = await teacher.get(`/curriculum/assistant?scheme=${sources[0].scheme_id}`);
    expect(afterApproval.status).toBe(200);
    expect(afterApproval.text).toContain('Lesson outcome');

    const approvedReview = await headTeacher.get(`/curriculum/${sources[0].id}/review`);
    expect(approvedReview.status).toBe(200);
    expect(approvedReview.text).toContain(`/curriculum/${sources[1].id}/review`);
    expect(approvedReview.text).toContain(`Next subject: Grade 2 ${sources[1].subject}`);

    const director = await loginAs('director');
    const directorApproval = await director.post(`/curriculum/${sources[1].id}/approve-source`)
      .type('form').send({ from: 'list' });
    expect(directorApproval.status).toBe(302);
    const directorApprovedSource = await authQueryOne(
      `SELECT source.status AS source_status, scheme.status AS scheme_status,
              approver.username AS approved_by
       FROM curriculum_sources source
       JOIN curriculum_schemes scheme ON scheme.source_id = source.id
       JOIN profiles approver ON approver.id = source.approved_by
       WHERE source.id = $1`, [sources[1].id]
    );
    expect(directorApprovedSource).toEqual({
      source_status: 'approved', scheme_status: 'active', approved_by: 'director'
    });

    const developerAssistant = await developer.get(`/curriculum/assistant?scheme=${sources[0].scheme_id}`);
    expect(developerAssistant.status).toBe(200);
    expect(developerAssistant.text).toContain('Download CSV to edit');
    expect(developerAssistant.text).toContain('Upload revised CSV');
    const teacherAssistant = await teacher.get(`/curriculum/assistant?scheme=${sources[0].scheme_id}`);
    expect(teacherAssistant.text).not.toContain('Download CSV to edit');

    const download = await developer.get(`/curriculum/${sources[0].id}/file`);
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toContain('text/csv');
    expect(download.headers['content-disposition']).toContain('attachment;');
    expect(download.text || download.body.toString('utf8')).toBe(curriculumCsv());
    expect((await teacher.get(`/curriculum/${sources[0].id}/file`)).status).toBe(404);

    const revisedUpload = await developer.post('/curriculum/upload-scheme')
      .attach('scheme_csv', Buffer.from(gradeExport.text.replace('Lesson outcome 1', 'Revised lesson outcome 1'), 'utf8'), {
        filename: revisedFileName,
        contentType: 'text/csv'
      });
    expect(revisedUpload.status).toBe(302);
    expect(revisedUpload.headers.location).toContain('uploaded%20for%20academic%20approval');

    const revisedSources = (await authQuery(
      `SELECT source.id, source.subject, source.status, source.pdf_path,
              scheme.id AS scheme_id, scheme.status AS scheme_status,
              scheme.file_name, scheme.year, scheme.version
       FROM curriculum_sources source
       JOIN curriculum_schemes scheme ON scheme.source_id = source.id
       WHERE source.uploaded_by=$1 AND scheme.file_name=$2
       ORDER BY source.subject`,
      [developerId, revisedFileName]
    )).rows;
    expect(revisedSources).toHaveLength(7);
    expect(revisedSources.every(source => source.version === 2)).toBe(true);
    expect(revisedSources.every(source =>
      source.status === 'pending' && source.scheme_status === 'pending_approval')).toBe(true);
    expect(new Set(revisedSources.map(source => source.subject))).toEqual(new Set(subjectNames));
    uploadedPaths.push(path.resolve('uploads', 'curriculum', path.basename(revisedSources[0].pdf_path)));
    sources.push(...revisedSources);
  });

  it('lets a Senior Teacher upload a new subject under row-level security', async () => {
    const seniorTeacher = await loginAs('seniorteacher');
    const upload = await seniorTeacher.post('/curriculum/upload-scheme')
      .attach('scheme_csv', Buffer.from(seniorCurriculumCsv(), 'utf8'), {
        filename: seniorFileName,
        contentType: 'text/csv'
      });

    expect(upload.status).toBe(302);
    expect(upload.headers.location).toContain('uploaded%20for%20academic%20approval');

    const seniorTeacherId = (await authQueryOne(
      `SELECT id FROM profiles WHERE username='seniorteacher'`
    )).id;
    const source = await authQueryOne(
      `SELECT source.id, source.pdf_path, scheme.id AS scheme_id
       FROM curriculum_sources source
       JOIN curriculum_schemes scheme ON scheme.source_id=source.id
       WHERE source.uploaded_by=$1 AND scheme.file_name=$2`,
      [seniorTeacherId, seniorFileName]
    );
    expect(source).toBeTruthy();
    expect((await authQueryOne(`SELECT name FROM subjects WHERE name=$1`, [seniorSubject])).name)
      .toBe(seniorSubject);
    sources.push(source);
    uploadedPaths.push(path.resolve('uploads', 'curriculum', path.basename(source.pdf_path)));
  });

  it('lets a Director download templates and upload a new pending grade scheme', async () => {
    const director = await loginAs('director');
    expect((await director.get('/curriculum/csv-template')).status).toBe(200);
    const upload = await director.post('/curriculum/upload-scheme')
      .attach('scheme_csv', Buffer.from([
        'lesson_id,subject,term,year,week,lesson_no,type,strand,sub_strand,outcomes,key_questions,competencies,values,learning_experiences,resources,assessment,source',
        `G5-DIRECTOR${stamp}-T1-W01-L1,${directorSubject},1,2027,1,1,teaching,Strand,Sub-strand,"Learning outcome",Question,Competency,Value,Learning experience,Resource,Assessment,Grade 5 curriculum`
      ].join('\n'), 'utf8'), {
        filename: directorFileName,
        contentType: 'text/csv'
      });

    expect(upload.status).toBe(302);
    expect(upload.headers.location).toContain('uploaded%20for%20academic%20approval');

    const directorId = (await authQueryOne(`SELECT id FROM profiles WHERE username='director'`)).id;
    const source = await authQueryOne(
      `SELECT source.id, source.pdf_path, source.uploaded_by_role,
              scheme.id AS scheme_id, scheme.status AS scheme_status
       FROM curriculum_sources source
       JOIN curriculum_schemes scheme ON scheme.source_id=source.id
       WHERE source.uploaded_by=$1 AND scheme.file_name=$2`,
      [directorId, directorFileName]
    );
    expect(source).toMatchObject({ uploaded_by_role: 'director', scheme_status: 'pending_approval' });
    const gradeExport = await director.get('/curriculum/grade-csv?grade_year=5%3A2027');
    expect(gradeExport.status).toBe(200);
    expect(parseCurriculumCsv(gradeExport.text).groups.map(group => group.subject)).toContain(directorSubject);
    sources.push(source);
    uploadedPaths.push(path.resolve('uploads', 'curriculum', path.basename(source.pdf_path)));
  });
});
