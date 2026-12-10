import { authenticateTestUser } from './auth-helper.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseCurriculumCsv } = require('../../src/lib/curriculum-csv.js');
const fileStorage = require('../../src/lib/file-storage.js');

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
const storedFiles = new Map();

async function loginAs(username) {
  return authenticateTestUser(username, 'password');
}

function curriculumCsv() {
  return [
    'lesson_id,subject,term,year,week,lesson_no,type,strand,sub_strand,outcomes,key_questions,competencies,values,learning_experiences,resources,assessment,source',
    ...subjects.map(([code, subject], index) =>
      `G2-${code}${stamp}-T1-W01-L1,${subject},1,2026,1,1,teaching,Strand,Sub-strand,"Lesson outcome ${index + 1}",Question,Competency,Value,Learners sort and classify objects in pairs.,Resource,Assessment,Grade 2 curriculum`
    )
  ].join('\n');
}

function seniorCurriculumCsv() {
  return [
    'lesson_id,subject,term,year,week,lesson_no,type,strand,sub_strand,outcomes,key_questions,competencies,values,learning_experiences,resources,assessment,source',
    `G4-SENIOR${stamp}-T1-W01-L1,${seniorSubject},1,2027,1,1,teaching,Strand,Sub-strand,"Learning outcome",Question,Competency,Value,Learners sort and classify objects in pairs.,Resource,Assessment,Grade 4 curriculum`
  ].join('\n');
}

beforeAll(async () => {
  vi.spyOn(fileStorage, 'uploadPath').mockImplementation(async (storedPath, buffer, contentType) => {
    const key = fileStorage.keyFromUploadPath(storedPath);
    if (!key) throw new Error('Invalid stored upload path.');
    storedFiles.set(key, { buffer: Buffer.from(buffer), contentType });
    return key;
  });
  vi.spyOn(fileStorage, 'download').mockImplementation(async key => storedFiles.get(key) || null);
  vi.spyOn(fileStorage, 'remove').mockImplementation(async key => { storedFiles.delete(key); });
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
  storedFiles.clear();
  vi.restoreAllMocks();
});

describe('Grade-wide curriculum CSV upload', () => {
  it('imports, downloads and revises a grade CSV while preserving academic approval', async () => {
    const developer = await loginAs('dev');
    const blankTemplate = await developer.get('/curriculum/csv-template');
    expect(blankTemplate.status).toBe(200);
    expect(blankTemplate.headers['content-type']).toContain('text/csv');
    expect(blankTemplate.headers['content-disposition']).toContain('curriculum-scheme-template.csv');
    expect(blankTemplate.text.split('\r\n')[0]).toContain('Lesson ID,Subject / learning area');
    expect(blankTemplate.text.endsWith('\r\n')).toBe(true);

    const upload = await developer.post('/curriculum/upload-scheme')
      .attach('scheme_csv', Buffer.from(curriculumCsv(), 'utf8'), {
        filename: fileName,
        contentType: 'text/csv'
      });

    expect(upload.status).toBe(302);
    expect(decodeURIComponent(upload.headers.location)).toContain('Upload complete:');
    expect(upload.headers.location).toContain('/curriculum/upload-scheme?success=');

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
    expect(exportedLessons.lessons.length).toBeGreaterThanOrEqual(subjects.length);
    expect(exportedLessons.groups.map(group => group.subject)).toEqual(expect.arrayContaining(subjectNames));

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

    const afterApproval = await headTeacher.get(`/curriculum/assistant?scheme=${sources[0].scheme_id}`);
    expect(afterApproval.status).toBe(200);
    expect(afterApproval.text).toContain('Lesson outcome');

    const approvedReview = await headTeacher.get(`/curriculum/${sources[0].id}/review`);
    expect(approvedReview.status).toBe(200);
    expect(approvedReview.text).toContain(`/curriculum/${sources[1].id}/review`);
    expect(approvedReview.text).toContain(`Next subject: Grade 2 ${sources[1].subject}`);

    const director = await loginAs('director');
    const directorApproval = await director.post(`/curriculum/${sources[1].id}/approve-source`);
    expect(directorApproval.status).toBe(302);
    expect(directorApproval.headers.location).toContain(`/curriculum/${sources[1].id}/review?success=`);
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
    expect(developerAssistant.text).toContain('Download current grade CSV');
    expect(developerAssistant.text).toContain('Upload revised CSV');
    const teacherAssistant = await teacher.get(`/curriculum/assistant?scheme=${sources[0].scheme_id}`);
    expect(teacherAssistant.text).not.toContain('Download CSV to edit');

    const download = await developer.get(`/curriculum/${sources[0].id}/file`);
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toContain('text/csv');
    expect(download.headers['content-disposition']).toContain('attachment;');
    const downloaded = parseCurriculumCsv(download.text || download.body.toString('utf8'));
    expect(downloaded.grade).toBe(2);
    expect(downloaded.year).toBe(2026);
    expect(downloaded.lessons).toHaveLength(subjects.length);
    expect(downloaded.lessons[0].outcomes).toBe('Lesson outcome 1');
    expect((await teacher.get(`/curriculum/${sources[0].id}/file`)).status).toBe(404);

    const previousSources = sources.slice();
    const preservedApprovedIds = [previousSources[0].id, previousSources[1].id];
    const differentUploaderId = previousSources[2].id;
    await authQuery(
      `UPDATE curriculum_sources SET uploaded_by_role = 'head_teacher' WHERE id = $1`,
      [differentUploaderId]
    );
    const revisedUpload = await developer.post('/curriculum/upload-scheme')
      .attach('scheme_csv', Buffer.from(curriculumCsv().replace('Lesson outcome 1', 'Revised lesson outcome 1'), 'utf8'), {
        filename: revisedFileName,
        contentType: 'text/csv'
      });
    expect(revisedUpload.status).toBe(302);
    expect(decodeURIComponent(revisedUpload.headers.location)).toContain('Upload complete:');
    expect(decodeURIComponent(revisedUpload.headers.location)).toContain('older unapproved versions');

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
    sources.push(...revisedSources);
    expect(revisedSources).toHaveLength(7);
    expect(revisedSources.every(source => source.version === 2)).toBe(true);
    expect(revisedSources.every(source =>
      source.status === 'pending' && source.scheme_status === 'pending_approval')).toBe(true);
    expect(new Set(revisedSources.map(source => source.subject))).toEqual(new Set(subjectNames));
    uploadedPaths.push(path.resolve('uploads', 'curriculum', path.basename(revisedSources[0].pdf_path)));

    const developerPendingIds = previousSources
      .filter(source => !preservedApprovedIds.includes(source.id) && source.id !== differentUploaderId)
      .map(source => source.id);
    const superseded = (await authQuery(
      `SELECT source.id, source.status, source.archived, source.file_purge_after,
              scheme.status AS scheme_status, scheme.archived_reason AS scheme_archived_reason
       FROM curriculum_sources source
       JOIN curriculum_schemes scheme ON scheme.source_id = source.id
       WHERE source.id = ANY($1::uuid[])`,
      [developerPendingIds]
    )).rows;
    expect(superseded).toHaveLength(developerPendingIds.length);
    expect(superseded.every(source =>
      source.status === 'rejected'
      && source.archived
      && source.file_purge_after
      && source.scheme_status === 'archived'
      && source.scheme_archived_reason === 'Superseded by a newer pending curriculum CSV upload'
    )).toBe(true);

    const retainedItems = await authQueryOne(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE approved_at IS NOT NULL)::int AS approved
       FROM curriculum_items
       WHERE source_id = ANY($1::uuid[])`,
      [developerPendingIds]
    );
    expect(retainedItems.total).toBeGreaterThan(0);
    expect(retainedItems.approved).toBe(0);

    const oldReview = await deputy.get(`/curriculum/${developerPendingIds[0]}/review`);
    expect(oldReview.status).toBe(200);
    expect(oldReview.text).toContain('Superseded by a newer upload');
    expect(oldReview.text).not.toContain('Approve curriculum');
    const pendingList = await deputy.get('/curriculum?status=pending');
    expect(developerPendingIds.every(id => !pendingList.text.includes(id))).toBe(true);
    expect(pendingList.text).toContain(differentUploaderId);

    const preservedApproved = (await authQuery(
      `SELECT source.id, source.status, source.archived, scheme.status AS scheme_status
       FROM curriculum_sources source
       JOIN curriculum_schemes scheme ON scheme.source_id = source.id
       WHERE source.id = ANY($1::uuid[])`,
      [preservedApprovedIds]
    )).rows;
    expect(preservedApproved.every(source =>
      source.status === 'approved' && !source.archived && source.scheme_status === 'active'
    )).toBe(true);
  });

  it('prevents a Senior Teacher from uploading revised curriculum CSV files', async () => {
    const seniorTeacher = await loginAs('seniorteacher');
    expect((await seniorTeacher.get('/curriculum/csv-template')).status).toBe(403);
    const upload = await seniorTeacher.post('/curriculum/upload-scheme')
      .attach('scheme_csv', Buffer.from(seniorCurriculumCsv(), 'utf8'), {
        filename: seniorFileName,
        contentType: 'text/csv'
      });

    expect(upload.status).toBe(403);
    expect(await authQueryOne(`SELECT id FROM subjects WHERE name=$1`, [seniorSubject])).toBeNull();
  });

  it('lets a Director download curriculum but reserves revised CSV uploads for the Developer', async () => {
    const director = await loginAs('director');
    const assistant = await director.get('/curriculum/assistant');
    expect(assistant.status).toBe(200);
    expect(assistant.text).not.toContain('Upload revised CSV');
    expect((await director.get('/curriculum/csv-template')).status).toBe(403);
    const upload = await director.post('/curriculum/upload-scheme')
      .attach('scheme_csv', Buffer.from([
        'lesson_id,subject,term,year,week,lesson_no,type,strand,sub_strand,outcomes,key_questions,competencies,values,learning_experiences,resources,assessment,source',
        `G5-DIRECTOR${stamp}-T1-W01-L1,${directorSubject},1,2027,1,1,teaching,Strand,Sub-strand,"Learning outcome",Question,Competency,Value,Learning experience,Resource,Assessment,Grade 5 curriculum`
      ].join('\n'), 'utf8'), {
        filename: directorFileName,
        contentType: 'text/csv'
      });

    expect(upload.status).toBe(403);
    const directorId = (await authQueryOne(`SELECT id FROM profiles WHERE username='director'`)).id;
    expect(await authQueryOne(
      `SELECT source.id FROM curriculum_sources source
       JOIN curriculum_schemes scheme ON scheme.source_id=source.id
       WHERE source.uploaded_by=$1 AND scheme.file_name=$2`,
      [directorId, directorFileName]
    )).toBeNull();
    const gradeExport = await director.get('/curriculum/grade-csv?grade=2&year=2026');
    expect(gradeExport.status).toBe(200);
    expect(gradeExport.headers['content-type']).toContain('text/csv');
    expect(gradeExport.headers['content-disposition']).toContain('grade-2-curriculum-2026.csv');
    expect(parseCurriculumCsv(gradeExport.text).groups.map(group => group.subject)).toContain(subjectNames[0]);
  });
});
