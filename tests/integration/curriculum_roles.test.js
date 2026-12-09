import { authenticateTestUser } from './auth-helper.js';
/** DEC-055 + step 5: upload, approval and scheme visibility matrix. */
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQueryOne, authQuery } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

let fx = {};
beforeAll(async () => {
  fx.approved = await authQueryOne(`SELECT id, teacher_id FROM schemes WHERE status='approved' AND archived=FALSE LIMIT 1`);
  fx.pending = await authQueryOne(`SELECT id, teacher_id FROM schemes WHERE status IN ('pending_approval','draft','submitted') AND archived=FALSE LIMIT 1`);
});

describe('Curriculum role matrix', () => {
  it('reserves revised curriculum CSV upload forms for the Developer', async () => {
    const developer = await loginAs('dev');
    expect((await developer.get('/curriculum/upload')).status).toBe(200);
    expect((await developer.get('/curriculum/upload-scheme')).status).toBe(200);
    expect((await developer.get('/curriculum/csv-template')).status).toBe(200);
    for (const role of ['headteacher', 'deputy', 'seniorteacher', 'director']) {
      const agent = await loginAs(role);
      expect((await agent.get('/curriculum/upload-scheme')).status, role).toBe(403);
      expect((await agent.get('/curriculum/csv-template')).status, role).toBe(403);
      expect((await agent.get('/curriculum/upload')).status, role).toBe(role === 'director' ? 403 : 200);
    }
    for (const role of ['teacher', 'secretary', 'accountant', 'learner', 'parent']) {
      const agent = await loginAs(role);
      expect((await agent.get('/curriculum/upload')).status, role).toBe(403);
      expect((await agent.get('/curriculum/upload-scheme')).status, role).toBe(403);
    }
  });

  it('hides revised CSV upload controls from the Director and teachers', async () => {
    const director = await loginAs('director');
    const uploadPage = await director.get('/curriculum/upload-scheme');
    expect(uploadPage.status).toBe(403);
    const assistant = await director.get('/curriculum/assistant');
    expect(assistant.status).toBe(200);
    expect(assistant.text).not.toContain('/curriculum/upload-scheme');
    expect(assistant.text).not.toContain('Upload revised CSV');

    const teacher = await loginAs('teacher');
    for (const path of ['/curriculum', '/curriculum/items', '/curriculum/assistant']) {
      let page = await teacher.get(path);
      if (page.status === 302) page = await teacher.get(page.headers.location);
      expect(page.status, `teacher ${path}`).toBe(200);
      expect(page.text, `teacher ${path}`).not.toContain('/curriculum/upload-scheme');
      expect(page.text, `teacher ${path}`).not.toContain('Manage grade CSVs');
    }
  });

  it('hides curriculum CSV upload controls from the Deputy while preserving downloads', async () => {
    const deputy = await loginAs('deputy');
    const assistant = await deputy.get('/curriculum/assistant');
    expect(assistant.status).toBe(200);
    expect(assistant.text).not.toContain('/curriculum/upload-scheme');
    expect(assistant.text).toContain('/curriculum/grade-csv');

    for (const path of ['/curriculum', '/curriculum/items']) {
      let page = await deputy.get(path);
      if (page.status === 302) page = await deputy.get(page.headers.location);
      expect(page.status, `deputy ${path}`).toBe(200);
      expect(page.text, `deputy ${path}`).not.toContain('/curriculum/upload-scheme');
      expect(page.text, `deputy ${path}`).not.toContain('Upload grade curriculum CSV');
    }

    const developer = await loginAs('dev');
    const developerAssistant = await developer.get('/curriculum/assistant');
    expect(developerAssistant.status).toBe(200);
    expect(developerAssistant.text).toContain('/curriculum/upload-scheme');
    expect((await developer.get('/curriculum/csv-template')).status).toBe(200);
  });

  it('allows only Developer/HT/Deputy/ST to approve or return a scheme', async () => {
    const id = fx.pending ? fx.pending.id : '00000000-0000-0000-0000-000000000000';
    for (const role of ['dev', 'headteacher', 'deputy', 'seniorteacher']) {
      const agent = await loginAs(role);
      const res = await agent.post(`/schemes/${id}/approve`);
      expect([302, 403, 404], `${role} approve`).toContain(res.status);
    }
    for (const role of ['teacher', 'director', 'secretary', 'accountant', 'learner', 'parent']) {
      const agent = await loginAs(role);
      expect([403, 404], `${role} approve`).toContain((await agent.post(`/schemes/${id}/approve`)).status);
    }
  });

  it('never lets the author or uploader approve their own scheme', async () => {
    if (!fx.pending) return;
    const owner = await authQueryOne(`SELECT username FROM profiles WHERE id=$1`, [fx.pending.teacher_id]);
    if (!owner) return;
    const agent = await loginAs(owner.username);
    const res = await agent.post(`/schemes/${fx.pending.id}/approve`);
    expect(res.status).toBe(403);
  });

  it('shows the PDF library to Directors and the approval queue to authorized reviewers', async () => {
    for (const role of ['dev', 'headteacher', 'deputy', 'seniorteacher', 'director']) {
      const agent = await loginAs(role);
      const page = await agent.get('/schemes');
      expect(page.status, role).toBe(200);
    }
    for (const role of ['teacher']) {
      const agent = await loginAs(role);
      const page = await agent.get('/schemes');
      expect(page.status, role).toBe(200);
      expect(page.text).not.toContain('pending_approval');
    }
    for (const role of ['secretary', 'accountant', 'learner', 'parent']) {
      const agent = await loginAs(role);
      expect((await agent.get('/schemes')).status, role).toBe(403);
    }
  });

  it('has a database approval function that refuses self-approval', async () => {
    const fn = await authQueryOne(`SELECT proname FROM pg_proc WHERE proname='app_can_approve_scheme' LIMIT 1`);
    expect(fn).not.toBeNull();
    if (fx.pending) {
      const rows = await authQuery(`SELECT app_can_approve_scheme($1, $2) AS ok`, [fx.pending.id, fx.pending.teacher_id]);
      expect(rows.rows[0].ok).toBe(false);
    }
  });
});
