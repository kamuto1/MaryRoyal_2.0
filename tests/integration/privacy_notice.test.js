import request from 'supertest';
import { describe, expect, it } from 'vitest';
import app from '../../src/server';

describe('Privacy notice', () => {
  it('is public, linked from sign-in, and labels implementation limits as a draft', async () => {
    const notice = await request(app).get('/privacy');
    const login = await request(app).get('/login');

    expect(notice.status).toBe(200);
    expect(notice.text).toContain('Data Protection &amp; Privacy Notice');
    expect(notice.text).toContain('Draft for School Approval');
    expect(notice.text).toMatch(/not currently recorded as a\s+dedicated sensitive-access event/);
    expect(notice.text).toContain('complete learner-data export');
    expect(login.status).toBe(200);
    expect(login.text).toContain('href="/privacy"');
  });
});
