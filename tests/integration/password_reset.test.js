import { authenticateTestUser } from './auth-helper.js';
/**
 * Password resets: role matrix, one-time temporary password, forced change,
 * session invalidation, audit without plaintext, and the 5-per-day cap.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

let fx = {};
const originals = [];

beforeAll(async () => {
  // Dedicated targets: these tests mutate passwords and must never race with
  // other suites that log in as the seeded teacher/learner accounts.
  fx.teacher = await authQueryOne(`
    INSERT INTO profiles (role, full_name, username, password_hash, status)
    SELECT 'teacher', 'Reset Test Teacher', 'reset-test-teacher', password_hash, 'active'
    FROM profiles WHERE username='teacher' RETURNING id, username, role, full_name`);
  fx.learner = await authQueryOne(`
    INSERT INTO profiles (role, full_name, username, password_hash, status)
    SELECT 'learner', 'Reset Test Learner', 'reset-test-learner', password_hash, 'active'
    FROM profiles WHERE username='learner' RETURNING id, username, role, full_name`);
  fx.director = await authQueryOne(`SELECT id, username, role FROM profiles WHERE role='director' LIMIT 1`);
  fx.developer = await authQueryOne(`SELECT id, username, role FROM profiles WHERE role='developer' LIMIT 1`);
  if (!fx.director || !fx.developer) {
    throw new Error('Seed accounts missing for password reset tests.');
  }
});

afterAll(async () => {
  await authQuery(`DELETE FROM audit_log WHERE actor_id = ANY($1::uuid[])`, [[fx.teacher?.id, fx.learner?.id].filter(Boolean)]);
  await authQuery(`DELETE FROM audit_log WHERE record_id = ANY($1::uuid[]) AND action IN ('RESET_PASSWORD','CHANGE_PASSWORD')`, [[fx.teacher?.id, fx.learner?.id].filter(Boolean)]);
  await authQuery(`DELETE FROM "session" WHERE sess->'user'->>'id' = ANY($1::text[])`, [[fx.teacher?.id, fx.learner?.id].filter(Boolean)]);
  await authQuery(`DELETE FROM profiles WHERE id = ANY($1::uuid[])`, [[fx.teacher?.id, fx.learner?.id].filter(Boolean)]);
});

describe('Password reset governance', () => {
  it('Developer resets a teacher: one-time password is >=12 chars and never stored in plain text', async () => {
    const dev = await loginAs('dev');
    const res = await dev.post(`/accounts/${fx.teacher.id}/reset-password`).type('form').send({});
    expect(res.status).toBe(200);
    const match = res.text.match(/id="tempPassword"[^>]*>\s*([A-Za-z0-9_-]{12,})\s*</);
    expect(match).not.toBeNull();
    const temp = match[1];
    expect(temp.length).toBeGreaterThanOrEqual(12);

    const stored = await authQueryOne('SELECT password_hash, must_change_password FROM profiles WHERE id=$1', [fx.teacher.id]);
    expect(stored.password_hash).not.toBe(temp);
    expect(stored.must_change_password).toBe(true);

    const audit = await authQueryOne(
      `SELECT after_data FROM audit_log WHERE action='RESET_PASSWORD' AND record_id=$1 ORDER BY created_at DESC LIMIT 1`,
      [fx.teacher.id]
    );
    expect(audit).not.toBeNull();
    expect(JSON.stringify(audit.after_data)).not.toContain(temp);
    expect(audit.after_data.temporary_password_length).toBe(temp.length);
  });

  it('Head Teacher cannot reset a Director and Director cannot reset a Developer (403)', async () => {
    const ht = await loginAs('headteacher');
    const byHt = await ht.post(`/accounts/${fx.director.id}/reset-password`).type('form').send({});
    expect(byHt.status).toBe(403);
    expect(byHt.text).toContain('cannot reset passwords');

    const director = await loginAs('director');
    const byDirector = await director.post(`/accounts/${fx.developer.id}/reset-password`).type('form').send({});
    expect(byDirector.status).toBe(403);
  });

  it('a temporary password forces a change at next login', async () => {
    const dev = await loginAs('dev');
    const reset = await dev.post(`/accounts/${fx.learner.id}/reset-password`).type('form').send({});
    const temp = reset.text.match(/id="tempPassword"[^>]*>\s*([A-Za-z0-9_-]{12,})\s*</)[1];

    const learner = request.agent(app);
    await learner.get('/login');
    const login = await learner.post('/login').type('form').send({
      username: fx.learner.username, password: temp, login_intent: 'manual'
    });
    expect(login.status).toBe(302);
    expect(login.headers.location).toBe('/privacy/accept');
    const acknowledgement = await learner.post('/privacy/accept').type('form').send({ acknowledged: 'yes' });
    expect(acknowledgement.status).toBe(302);
    expect(acknowledgement.headers.location).toBe('/accounts/change-password');
    const blocked = await learner.get('/dashboard');
    expect(blocked.status).toBe(302);
    expect(blocked.headers.location).toBe('/accounts/change-password');

    const changed = await learner.post('/accounts/change-password').type('form').send({
      current: temp, password: 'NewTemporaryPass1', confirm: 'NewTemporaryPass1'
    });
    expect(changed.status).toBe(302);
    const after = await authQueryOne('SELECT must_change_password FROM profiles WHERE id=$1', [fx.learner.id]);
    expect(after.must_change_password).toBe(false);
    const dash = await learner.get('/dashboard');
    expect(dash.status).toBe(200);
  });

  it('stops at 5 resets per acting user in 24 hours', async () => {
    await authQuery(`DELETE FROM audit_log WHERE actor_id=(SELECT id FROM profiles WHERE username='dev') AND action='RESET_PASSWORD'`);
    const dev = await loginAs('dev');
    for (let i = 0; i < 5; i++) {
      const res = await dev.post(`/accounts/${fx.teacher.id}/reset-password`).type('form').send({});
      expect(res.status).toBe(200);
    }
    const sixth = await dev.post(`/accounts/${fx.teacher.id}/reset-password`).type('form').send({});
    expect(sixth.status).toBe(429);
    expect(sixth.text).toContain('maximum of 5 password resets');
  });
});
