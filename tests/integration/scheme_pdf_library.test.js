import { authenticateTestUser } from './auth-helper.js';
/** Uploaded scheme PDFs remain private until an academic leader approves them. */
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { authQuery, authQueryOne } from '../../src/db/connection';

const STAMP = Date.now();
const SUBJECT = `Scheme PDF Fixture ${STAMP}`;
const PDF = Buffer.from('%PDF-1.4\n% scheme fixture\n%%EOF');
let documentId = null;
let storedPath = null;

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

function upload(agent, grade = '0') {
  return agent.post('/schemes/documents/upload')
    .field('grade', grade)
    .field('subject', SUBJECT)
    .field('term', '1')
    .field('year', '2026')
    .attach('scheme_pdf', PDF, { filename: 'PP2 CRE scheme.pdf', contentType: 'application/pdf' });
}

afterAll(async () => {
  if (!documentId) {
    const row = await authQueryOne(
      `SELECT id, file_path FROM curriculum_scheme_documents WHERE subject=$1`,
      [SUBJECT]
    );
    documentId = row?.id || null;
    storedPath = row?.file_path || null;
  }
  if (!documentId) return;
  await authQuery(`DELETE FROM curriculum_scheme_documents WHERE id=$1`, [documentId]);
  const absolute = path.resolve(String(storedPath || '').replace(/^\//, ''));
  if (storedPath && fs.existsSync(absolute)) fs.unlinkSync(absolute);
});

describe('Scheme PDF library', () => {
  it('routes uploaded PDFs through approval before teachers can view them', async () => {
    const developer = await loginAs('dev');
    expect((await developer.get('/schemes/documents/upload')).status).toBe(200);
    for (const username of ['headteacher', 'deputy', 'seniorteacher']) {
      expect((await (await loginAs(username)).get('/schemes/documents/upload')).status).toBe(200);
    }
    for (const username of ['teacher', 'director']) {
      const user = await loginAs(username);
      expect((await user.get('/schemes/documents/upload')).status).toBe(403);
    }

    const uploaded = await upload(developer);
    expect(uploaded.status).toBe(302);
    const row = await authQueryOne(
      `SELECT id, file_path, grade, subject, term, year, uploaded_by, status
       FROM curriculum_scheme_documents WHERE subject=$1`,
      [SUBJECT]
    );
    expect(row).toMatchObject({ grade: 0, subject: SUBJECT, term: 1, year: 2026, status: 'pending' });
    documentId = row.id;
    storedPath = row.file_path;

    const teacher = await loginAs('teacher');
    const library = await teacher.get(`/schemes?grade=0&subject=${encodeURIComponent(SUBJECT)}&term=1&year=2026`);
    expect(library.status).toBe(200);
    expect(library.text).not.toContain('PP2 CRE scheme.pdf');
    expect(library.text).not.toContain('href="/schemes/documents/upload"');
    expect((await teacher.get(`/schemes/documents/${documentId}`)).status).toBe(404);
    expect((await teacher.get(`/schemes/documents/${documentId}/file`)).status).toBe(404);

    const seniorTeacher = await loginAs('seniorteacher');
    const reviewerView = await seniorTeacher.get(`/schemes/documents/${documentId}`);
    expect(reviewerView.status).toBe(200);
    expect(reviewerView.text).toContain('Approve PDF');
    expect((await seniorTeacher.post(`/schemes/documents/${documentId}/approve`).type('form').send({})).status).toBe(302);
    const approval = await authQueryOne(
      `SELECT status, approved_by FROM curriculum_scheme_documents WHERE id=$1`, [documentId]
    );
    expect(approval.status).toBe('approved');
    expect(String(approval.approved_by)).toBe(String((await authQueryOne(
      `SELECT id FROM profiles WHERE username='seniorteacher'`
    )).id));

    const approvedLibrary = await teacher.get(`/schemes?grade=0&subject=${encodeURIComponent(SUBJECT)}&term=1&year=2026`);
    expect(approvedLibrary.text).toContain('PP2 CRE scheme.pdf');
    const detail = await teacher.get(`/schemes/documents/${documentId}`);
    expect(detail.status).toBe(200);
    expect(detail.text).toContain('PP2 CRE scheme.pdf');
    const pdf = await teacher.get(`/schemes/documents/${documentId}/file`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/application\/pdf/);
    expect(pdf.headers['content-disposition']).toContain('inline');
    expect(pdf.body.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const downloaded = await teacher.get(`/schemes/documents/${documentId}/file?download=1`);
    expect(downloaded.headers['content-disposition']).toContain('attachment');
    expect((await teacher.get(storedPath)).status).toBe(404);
  });

  it('rejects duplicate PDFs without leaving an extra library record', async () => {
    const developer = await loginAs('dev');
    const duplicate = await upload(developer);
    expect(duplicate.status).toBe(409);
    const rows = await authQuery(
      `SELECT id FROM curriculum_scheme_documents WHERE subject=$1`, [SUBJECT]
    );
    expect(rows.rows).toHaveLength(1);
  });

  it('does not expose the upload form to a Director or allow a non-uploader role POST', async () => {
    const director = await loginAs('director');
    const response = await director.post('/schemes/documents/upload')
      .field('grade', '0')
      .field('subject', `${SUBJECT}-director`)
      .field('term', '1')
      .field('year', '2026');
    expect(response.status).toBe(403);
  });
});
