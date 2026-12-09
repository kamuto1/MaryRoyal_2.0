import { authenticateTestUser } from './auth-helper.js';
/** Step 1: upload roles are enforced over real HTTP sessions; RLS allows the signed-in uploader. */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { authQuery, authQueryOne } from '../../src/db/connection';

const require = createRequire(import.meta.url);
const fileStorage = require('../../src/lib/file-storage.js');
const PDF = path.resolve('docs/kicd/GRADE-9-AGRICULTURE-NUTRITION-1.pdf');
const PDF_BUFFER = fs.readFileSync(PDF);
const PDF_HASH = createHash('sha256').update(PDF_BUFFER).digest('hex');
const STAMP = Date.now();
const created = [];
const storedFiles = new Map();

const ROLES = [
  { username: 'dev', allowed: true },
  { username: 'headteacher', allowed: true },
  { username: 'deputy', allowed: true },
  { username: 'seniorteacher', allowed: true },
  { username: 'teacher', allowed: false },
  { username: 'director', allowed: false },
  { username: 'secretary', allowed: false },
  { username: 'accountant', allowed: false },
  { username: 'staff', allowed: false },
  { username: 'learner', allowed: false },
  { username: 'parent', allowed: false }
];

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

function uploadMetadata(subject) {
  return {
    grade: '9',
    subject,
    year: '2026',
    fileName: 'grade9-agriculture.pdf',
    fileSize: String(PDF_BUFFER.length),
    fileHash: PDF_HASH
  };
}

async function upload(agent, subject) {
  const metadata = uploadMetadata(subject);
  const signed = await agent.post('/curriculum/upload/sign').type('form').send(metadata);
  if (signed.status !== 200) return { response: signed, filePath: null };

  const filePath = signed.body.filePath;
  const key = fileStorage.keyFromUploadPath(filePath);
  storedFiles.set(key, { buffer: PDF_BUFFER, contentType: 'application/pdf' });
  const response = await agent.post('/curriculum/upload/complete').type('form').send({
    ...metadata,
    filePath,
    proof: signed.body.proof
  });
  return { response, filePath };
}

beforeAll(async () => {
  expect(fs.existsSync(PDF), `missing local PDF ${PDF}`).toBe(true);
  vi.spyOn(fileStorage, 'createSignedUploadUrl')
    .mockResolvedValue({ signedUrl: 'https://storage.example.test/signed-upload' });
  vi.spyOn(fileStorage, 'objectInfo').mockImplementation(async filePath => {
    const stored = storedFiles.get(fileStorage.keyFromUploadPath(filePath));
    return stored ? { size: stored.buffer.length, contentType: stored.contentType } : null;
  });
  vi.spyOn(fileStorage, 'download').mockImplementation(async key => storedFiles.get(key) || null);
  vi.spyOn(fileStorage, 'remove').mockImplementation(async key => { storedFiles.delete(key); });
});

afterAll(async () => {
  for (const id of created) {
    const row = await authQueryOne(`SELECT pdf_path FROM curriculum_sources WHERE id=$1`, [id]);
    if (row?.pdf_path) {
      storedFiles.delete(fileStorage.keyFromUploadPath(row.pdf_path));
    }
    await authQuery(`DELETE FROM curriculum_candidates WHERE source_id=$1`, [id]);
    await authQuery(`DELETE FROM kicd_processing_log WHERE source_id=$1`, [id]);
    await authQuery(`DELETE FROM curriculum_sources WHERE id=$1`, [id]);
  }
  storedFiles.clear();
  vi.restoreAllMocks();
});

describe('Upload permissions and RLS insert policy', () => {
  for (const { username, allowed } of ROLES) {
    it(`${username}: GET/POST upload and upload control match the role matrix`, async () => {
      const agent = await loginAs(username);
      const page = await agent.get('/curriculum/upload');
      expect(page.status, `${username} GET /curriculum/upload`).toBe(allowed ? 200 : 403);
      if (page.status === 200) {
        expect(page.text).toContain('Upload curriculum design');
      }

      const subject = `Upload RLS ${username} ${STAMP}`;
      const uploadResult = await upload(agent, subject);
      const res = uploadResult.response;
      if (!allowed) {
        expect(res.status, `${username} POST /curriculum/upload/sign`).toBe(403);
        expect(await authQueryOne(`SELECT id FROM curriculum_sources WHERE subject=$1`, [subject])).toBeNull();
        return;
      }

      expect(res.status, `${username} POST /curriculum/upload/complete`).toBe(200);
      expect(res.body.success).toBe(true);
      const row = await authQueryOne(
        `SELECT cs.id, cs.status, cs.uploaded_by, cs.source_type, p.username
         FROM curriculum_sources cs JOIN profiles p ON p.id=cs.uploaded_by WHERE cs.subject=$1`,
        [subject]
      );
      expect(row, 'source row inserted by the signed-in user').not.toBeNull();
      expect(row.username).toBe(username);
      expect(row.status).toBe('pending');
      expect(row.source_type).toBe('school_design');
      created.push(row.id);
    });
  }

  it('requires a curriculum design approval before teachers can view its PDF', async () => {
    const developer = await loginAs('dev');
    const subject = `Upload RLS Published ${STAMP}`;
    const { response: uploaded } = await upload(developer, subject);
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.success).toBe(true);
    const row = await authQueryOne(
      `SELECT cs.id, cs.status, cs.source_type, cs.uploaded_by_role
       FROM curriculum_sources cs WHERE cs.subject=$1`, [subject]
    );
    expect(row).toMatchObject({
      status: 'pending',
      source_type: 'school_design',
      uploaded_by_role: 'developer'
    });
    created.push(row.id);

    const teacher = await loginAs('teacher');
    const dashboard = await teacher.get('/dashboard');
    expect(dashboard.status).toBe(200);
    expect(dashboard.text).not.toContain('/curriculum/upload');
    expect(dashboard.text).not.toContain('Upload design');

    const list = await teacher.get('/curriculum');
    expect(list.status).toBe(200);
    expect(list.text).not.toContain(subject);
    expect((await teacher.get(`/curriculum/${row.id}/document`)).status).toBe(404);
    expect((await teacher.get(`/curriculum/${row.id}/file`)).status).toBe(404);

    const headTeacher = await loginAs('headteacher');
    expect((await headTeacher.post(`/curriculum/${row.id}/approve-source`).type('form').send({})).status).toBe(302);

    const approvedList = await teacher.get(`/curriculum?q=${encodeURIComponent(subject)}`);
    expect(approvedList.text).toContain(subject);
    const document = await teacher.get(`/curriculum/${row.id}/document`);
    expect(document.status).toBe(200);
    const pdf = await teacher.get(`/curriculum/${row.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/application\/pdf/);
    expect((await teacher.get(`/curriculum/${row.id}/file`)).status).toBe(404);
  });
});
