import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

const username = `session_security_${Date.now().toString(36)}`;
let profileId;

beforeAll(async () => {
  profileId = (await authQueryOne(
    `INSERT INTO profiles (username, full_name, role, password_hash, status, must_change_password)
     VALUES ($1, 'Session Security Test', 'teacher', crypt('password', gen_salt('bf')), 'active', FALSE)
     RETURNING id`,
    [username]
  )).id;
});

afterAll(async () => {
  if (!profileId) return;
  await authQuery(`DELETE FROM "session" WHERE sess->'user'->>'id'=$1`, [profileId]);
  await authQuery(`DELETE FROM privacy_notice_acknowledgements WHERE profile_id=$1`, [profileId]);
  await authQuery(`DELETE FROM audit_log WHERE actor_id=$1`, [profileId]);
  await authQuery(`DELETE FROM profiles WHERE id=$1`, [profileId]);
});

describe('session security and deliberate sign-in', () => {
  it('requires a submit-button intent, expires idle sessions, and prevents back navigation after logout', async () => {
    const agent = request.agent(app);
    const loginPage = await agent.get('/login');
    expect(loginPage.status).toBe(200);
    expect(loginPage.text).toContain('<form method="POST" action="/login" autocomplete="off">');
    expect(loginPage.text).toContain('name="login_intent" value="manual"');
    expect(loginPage.text).not.toContain('autocomplete="current-password"');

    const automatic = await agent.post('/login').type('form').send({
      username,
      password: 'password'
    });
    expect(automatic.status).toBe(400);
    expect(automatic.text).toContain('Please press Sign in securely to continue.');

    const login = await agent.post('/login').type('form').send({
      username,
      password: 'password',
      login_intent: 'manual'
    });
    expect(login.status).toBe(302);
    expect(login.headers.location).toBe('/privacy/accept');
    const cookie = login.headers['set-cookie'].join('; ');
    const expires = new Date(cookie.match(/Expires=([^;]+)/i)?.[1] || '');
    expect(Number.isNaN(expires.getTime())).toBe(false);
    expect(expires.getTime()).toBeGreaterThan(Date.now() + 14 * 60 * 1000);
    expect(expires.getTime()).toBeLessThan(Date.now() + 16 * 60 * 1000);

    const acknowledgement = await agent.post('/privacy/accept').type('form').send({ acknowledged: 'yes' });
    expect(acknowledgement.status).toBe(302);
    expect(acknowledgement.headers.location).toBe('/dashboard');
    const dashboard = await agent.get('/dashboard');
    expect(dashboard.status).toBe(200);
    expect(dashboard.headers['cache-control']).toContain('no-store');
    expect(dashboard.text).toContain('id="idleLogoutForm"');
    expect(dashboard.text).toContain('Number(900000)');

    const logout = await agent.post('/logout').type('form').send({});
    expect(logout.status).toBe(303);
    expect(logout.headers['set-cookie'].join('; ')).toMatch(/connect\.sid=;/);

    const backNavigation = await agent.get('/dashboard');
    expect(backNavigation.status).toBe(302);
    expect(backNavigation.headers.location).toContain('/login');
  });
});
