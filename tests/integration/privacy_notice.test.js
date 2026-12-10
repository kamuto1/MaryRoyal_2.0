import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';
import { PRIVACY_NOTICE_VERSION } from '../../src/lib/privacy-notice';

const username = `privacy_ack_${Date.now().toString(36)}`;
let profileId;

beforeAll(async () => {
  profileId = (await authQueryOne(
    `INSERT INTO profiles (username, full_name, role, password_hash, status, must_change_password)
     VALUES ($1, 'Privacy Test Learner', 'learner', crypt('password', gen_salt('bf')), 'active', FALSE)
     RETURNING id`,
    [username]
  )).id;
});

afterAll(async () => {
  if (!profileId) return;
  await authQuery(`DELETE FROM "session" WHERE sess->'user'->>'id'=$1`, [profileId]);
  await authQuery(`DELETE FROM audit_log WHERE actor_id=$1`, [profileId]);
  await authQuery(`DELETE FROM profiles WHERE id=$1`, [profileId]);
});

describe('Privacy notice', () => {
  it('is public, linked from sign-in, and identifies the school as responsible for its records', async () => {
    const notice = await request(app).get('/privacy');
    const login = await request(app).get('/login');

    expect(notice.status).toBe(200);
    expect(notice.text).toContain('Data Protection &amp; Privacy Notice');
    expect(notice.text).toContain('Who is responsible?');
    expect(notice.text).toContain('Mary Royal School manages the information in this portal.');
    expect(notice.text).toMatch(/not currently recorded as a\s+dedicated sensitive-access event/);
    expect(notice.text).toContain('complete in-app learner-data export');
    expect(login.status).toBe(200);
    expect(login.text).toContain('href="/privacy"');
  });

  it('requires acknowledgement immediately after password sign-in before protected pages', async () => {
    const agent = request.agent(app);
    await agent.get('/login');
    const login = await agent.post('/login').type('form').send({
      username, password: 'password', login_intent: 'manual'
    });
    expect(login.status).toBe(302);
    expect(login.headers.location).toBe('/privacy/accept');

    const blocked = await agent.get('/dashboard');
    expect(blocked.status).toBe(302);
    expect(blocked.headers.location).toBe('/privacy/accept');

    const page = await agent.get('/privacy/accept');
    expect(page.status).toBe(200);
    expect(page.text).toContain('privacy-acknowledged');
    expect(page.headers['cache-control']).toContain('no-store');

    const missingCheck = await agent.post('/privacy/accept').type('form').send({});
    expect(missingCheck.status).toBe(400);

    const accepted = await agent.post('/privacy/accept').type('form').send({ acknowledged: 'yes' });
    expect(accepted.status).toBe(302);
    expect(accepted.headers.location).toBe('/dashboard');
    const dashboard = await agent.get('/dashboard');
    expect(dashboard.status).toBe(200);

    const record = await authQueryOne(
      `SELECT notice_version FROM privacy_notice_acknowledgements
       WHERE profile_id=$1 AND notice_version=$2`,
      [profileId, PRIVACY_NOTICE_VERSION]
    );
    expect(record).toEqual({ notice_version: PRIVACY_NOTICE_VERSION });

    await authQuery(
      `UPDATE privacy_notice_acknowledgements
       SET notice_version = 'previous-version'
       WHERE profile_id = $1`,
      [profileId]
    );
    await agent.post('/logout').type('form').send({});
    const returningLogin = await agent.post('/login').type('form').send({
      username, password: 'password', login_intent: 'manual'
    });
    expect(returningLogin.status).toBe(302);
    expect(returningLogin.headers.location).toBe('/dashboard');

    const alreadyAcknowledged = await agent.get('/privacy/accept');
    expect(alreadyAcknowledged.status).toBe(302);
    expect(alreadyAcknowledged.headers.location).toBe('/dashboard');
  });
});
