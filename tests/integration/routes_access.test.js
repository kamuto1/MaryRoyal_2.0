import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../../src/server';

describe('Integration: Route Security & Role Access (Section 5 & 11)', () => {
  it('redirects unauthenticated users from protected dashboard to /login', async () => {
    const res = await request(app).get('/dashboard').set('Cookie', '');
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('/login');
  });

  it('redirects unauthenticated users from /attendance to /login', async () => {
    const res = await request(app).get('/attendance');
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('/login');
  });

  it('redirects unauthenticated users from /finance to /login', async () => {
    const res = await request(app).get('/finance');
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('/login');
  });

  it('allows unauthenticated access to the login page', async () => {
    const res = await request(app).get('/login');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Mary Royal School');
    expect(res.text).toMatch(/sign in/i);
  });

  it('allows unauthenticated access to the anonymous feedback form', async () => {
    const res = await request(app).get('/feedback');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Anonymous Feedback Box');
    expect(res.text).toContain('Our Strict Privacy Guarantee');
  });

  it('serves static assets with long-lived cache headers', async () => {
    const res = await request(app).get('/static/css/style.css');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBeDefined();
  });
});
