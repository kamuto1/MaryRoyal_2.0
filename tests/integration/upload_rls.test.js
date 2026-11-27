import { authenticateTestUser } from './auth-helper.js';
/** Step 1: upload roles are enforced over real HTTP sessions; RLS allows the signed-in uploader. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

const PDF = path.resolve('docs/kicd/GRADE-9-AGRICULTURE-NUTRITION-1.pdf');
const STAMP = Date.now();
const created = [];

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

function upload(agent, subject) {
  return agent.post('/curriculum/upload')
    .field('grade', '9')
    .field('subject', subject)
    .field('term', '1')
    .field('year', '2026')
    .attach('curriculum_pdf', fs.readFileSync(PDF), { filename: 'grade9-agriculture.pdf', contentType: 'application/pdf' });
}

beforeAll(async () => {
  expect(fs.existsSync(PDF), `missing local PDF ${PDF}`).toBe(true);
});

afterAll(async () => {
  for (const id of created) {
    const row = await authQueryOne(`SELECT pdf_path FROM curriculum_sources WHERE id=$1`, [id]);
    if (row?.pdf_path) {
      const absolute = path.resolve(String(row.pdf_path).replace(/^\//, ''));
      if (fs.existsSync(absolute)) fs.unlinkSync(absolute);
    }
    await authQuery(`DELETE FROM curriculum_candidates WHERE source_id=$1`, [id]);
    await authQuery(`DELETE FROM kicd_processing_log WHERE source_id=$1`, [id]);
    await authQuery(`DELETE FROM curriculum_sources WHERE id=$1`, [id]);
  }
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
      // A refused role is rejected before multer consumes the body; send plain
      // fields so the early 403 does not reset the client's file stream.
      const res = allowed
        ? await upload(agent, subject)
        : await agent.post('/curriculum/upload')
          .field('grade', '9').field('subject', subject).field('term', '1').field('year', '2026');
      if (!allowed) {
        expect(res.status, `${username} POST /curriculum/upload`).toBe(403);
        expect(await authQueryOne(`SELECT id FROM curriculum_sources WHERE subject=$1`, [subject])).toBeNull();
        return;
      }

      expect([302, 303], `${username} POST /curriculum/upload`).toContain(res.status);
      const row = await authQueryOne(
        `SELECT cs.id, cs.status, cs.uploaded_by, cs.source_type, p.username
         FROM curriculum_sources cs JOIN profiles p ON p.id=cs.uploaded_by WHERE cs.subject=$1`,
        [subject]
      );
      expect(row, 'source row inserted by the signed-in user').not.toBeNull();
      expect(row.username).toBe(username);
      expect(row.status).toBe('pending');
      created.push(row.id);
    });
  }

  it('requires a curriculum design approval before teachers can view its PDF', async () => {
    const developer = await loginAs('dev');
    const subject = `Upload RLS Published ${STAMP}`;
    const uploaded = await upload(developer, subject);
    expect([302, 303]).toContain(uploaded.status);
    const row = await authQueryOne(
      `SELECT cs.id, cs.status, cs.source_type, cs.uploaded_by_role
       FROM curriculum_sources cs WHERE cs.subject=$1`, [subject]
    );
    expect(row).toMatchObject({
      status: 'pending',
      source_type: 'official_kicd',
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
    const pdf = await teacher.get(`/curriculum/${row.id}/file`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/application\/pdf/);
  });
});
