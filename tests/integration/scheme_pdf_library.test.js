import { authenticateTestUser } from './auth-helper.js';
/** Uploaded scheme PDFs remain private until an academic leader approves them. */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { authQuery, authQueryOne } from '../../src/db/connection';

const require = createRequire(import.meta.url);
const fileStorage = require('../../src/lib/file-storage.js');
const STAMP = Date.now();
const SUBJECT = `Scheme PDF Fixture ${STAMP}`;
const PDF = Buffer.from('%PDF-1.4\n% scheme fixture\n%%EOF');
const FILE_HASH = createHash('sha256').update(PDF).digest('hex');
const FILE_NAME = 'PP2 CRE scheme.pdf';
let documentId = null;
let storedPath = null;
let signedDownload;
const storedFiles = new Map();

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

async function upload(agent, grade = '0', subject = SUBJECT) {
  const metadata = {
    grade,
    subject,
    term: '1',
    year: '2026',
    fileName: FILE_NAME,
    fileSize: String(PDF.length),
    fileHash: FILE_HASH
  };
  const signed = await agent.post('/schemes/documents/upload/sign').type('form').send(metadata);
  if (signed.status !== 200) return signed;

  storedPath = signed.body.filePath;
  storedFiles.set(fileStorage.keyFromUploadPath(storedPath), {
    buffer: PDF,
    contentType: 'application/pdf'
  });
  return agent.post('/schemes/documents/upload/complete').type('form').send({
    ...metadata,
    filePath: storedPath,
    proof: signed.body.proof
  });
}

beforeAll(async () => {
  vi.spyOn(fileStorage, 'createSignedUploadUrl')
    .mockResolvedValue({ signedUrl: 'https://storage.example.test/signed-upload' });
  vi.spyOn(fileStorage, 'objectInfo').mockImplementation(async filePath => {
    const stored = storedFiles.get(fileStorage.keyFromUploadPath(filePath));
    return stored ? { size: stored.buffer.length, contentType: stored.contentType } : null;
  });
  vi.spyOn(fileStorage, 'download').mockImplementation(async key => storedFiles.get(key) || null);
  signedDownload = vi.spyOn(fileStorage, 'createSignedDownloadUrl')
    .mockResolvedValue('https://storage.example.test/signed-download');
  vi.spyOn(fileStorage, 'remove').mockImplementation(async key => { storedFiles.delete(key); });
});

afterAll(async () => {
  await authQuery(`DELETE FROM curriculum_scheme_documents WHERE subject LIKE $1`, [`${SUBJECT}%`]);
  if (storedPath) storedFiles.delete(fileStorage.keyFromUploadPath(storedPath));
  storedFiles.clear();
  vi.restoreAllMocks();
});

describe('Scheme PDF library', () => {
  it('routes uploaded PDFs through approval before teachers can view them', async () => {
    const developer = await loginAs('dev');
    expect((await developer.get('/schemes/documents/upload')).status).toBe(200);
    for (const username of ['headteacher', 'deputy', 'seniorteacher']) {
      expect((await (await loginAs(username)).get('/schemes/documents/upload')).status).toBe(200);
    }
    expect((await (await loginAs('teacher')).get('/schemes/documents/upload')).status).toBe(403);
    expect((await (await loginAs('director')).get('/schemes/documents/upload')).status).toBe(200);

    const uploaded = await upload(developer);
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.success).toBe(true);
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
    expect(pdf.status).toBe(302);
    expect(pdf.headers.location).toBe('https://storage.example.test/signed-download');
    expect(signedDownload).toHaveBeenLastCalledWith(
      fileStorage.keyFromUploadPath(storedPath), 3600, { download: false }
    );

    const downloaded = await teacher.get(`/schemes/documents/${documentId}/file?download=1`);
    expect(downloaded.status).toBe(302);
    expect(downloaded.headers.location).toBe('https://storage.example.test/signed-download');
    expect(signedDownload).toHaveBeenLastCalledWith(
      fileStorage.keyFromUploadPath(storedPath), 3600, { download: FILE_NAME }
    );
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

  it('allows the Director to start a scheme PDF upload', async () => {
    const director = await loginAs('director');
    expect((await director.get('/schemes/documents/upload')).status).toBe(200);
    const uploaded = await upload(director, '1', `${SUBJECT} director`);
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.success).toBe(true);
    const row = await authQueryOne(
      `SELECT uploaded_by, status FROM curriculum_scheme_documents WHERE subject=$1`,
      [`${SUBJECT} director`]
    );
    expect(row).toMatchObject({
      uploaded_by: expect.any(String),
      status: 'pending'
    });
  });

  it('continues to block a non-uploader role from starting a scheme PDF upload', async () => {
    const teacher = await loginAs('teacher');
    expect((await teacher.get('/schemes/documents/upload')).status).toBe(403);
    expect((await teacher.post('/schemes/documents/upload/sign').type('form').send({})).status).toBe(403);
    expect((await teacher.post('/schemes/documents/upload/complete').type('form').send({})).status).toBe(403);
  });
});
