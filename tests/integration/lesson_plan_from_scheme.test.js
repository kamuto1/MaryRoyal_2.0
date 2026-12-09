import { authenticateTestUser } from './auth-helper.js';
/** Legacy routes now direct teachers to the weekly Curriculum Assistant. */
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../../src/server';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

describe('Legacy scheme lesson routes', () => {
  it('redirects the old scheme list and detail pages to the Curriculum Assistant', async () => {
    const teacher = await loginAs('teacher');
    const list = await teacher.get('/lesson-plans/from-scheme');
    expect(list.status).toBe(302);
    expect(list.headers.location).toBe('/curriculum/assistant');

    const detail = await teacher.get('/lesson-plans/from-scheme/00000000-0000-0000-0000-000000000001');
    expect(detail.status).toBe(302);
    expect(detail.headers.location).toBe('/curriculum/assistant');
  });

  it('does not create legacy lesson plans from the old POST route', async () => {
    const teacher = await loginAs('teacher');
    const response = await teacher.post('/lesson-plans/from-scheme/00000000-0000-0000-0000-000000000001/new');
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe('/curriculum/assistant');
  });

  it('keeps Director access on the legacy routes while redirecting to the current workspace', async () => {
    const director = await loginAs('director');
    const response = await director.get('/lesson-plans/from-scheme');
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe('/curriculum/assistant');
  });
});
