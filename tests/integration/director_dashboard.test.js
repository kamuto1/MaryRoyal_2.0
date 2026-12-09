import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import request from 'supertest';
import { authenticateTestUser } from './auth-helper.js';
const require = createRequire(import.meta.url);
const OTPAuth = require('otpauth');
const app = require('../../src/server');
const { authQuery, authQueryOne } = require('../../src/db/connection');

describe('Director dashboard', () => {
  it('renders the school-wide executive overview', async () => {
    const director = await authenticateTestUser('director');
    const response = await director.get('/dashboard');

    expect(response.status).toBe(200);
    expect(response.text).toContain('Executive overview');
    expect(response.text).toContain('School metrics');
    expect(response.text).toContain('Active learners');
    expect(response.text).toContain('Recent system activity');
  });

  it('lets the Director access school-wide learning workspaces', async () => {
    const director = await authenticateTestUser('director');
    const assignments = await director.get('/learning/assignments');

    expect(assignments.status).toBe(200);
    expect(assignments.text).toContain('href="/learning/assignments/new"');

    const authoring = await director.get('/learning/assignments/new');
    expect(authoring.status).toBe(200);
    expect(authoring.text).toContain('Create learning task');
    expect(authoring.text).not.toContain('No class and subject assignments are linked');

    const questionBank = await director.get('/learning/question-bank');
    expect(questionBank.status).toBe(200);
    expect(questionBank.text).toContain('My question bank');

    const auditLog = await director.get('/audit');
    expect(auditLog.status).toBe(200);
    expect(auditLog.text).toContain('Review school-wide actions and changes');
    expect(auditLog.text).toContain('Staff member');
  });

  it('lets the Director replace a lost authenticator and then open the overview', async () => {
    await authenticateTestUser('director');
    const profile = await authQueryOne(
      'SELECT id, totp_secret FROM profiles WHERE username = $1',
      ['director']
    );
    const previousAuditRows = await authQuery(
      `SELECT id FROM audit_log WHERE actor_id = $1 AND action = 'RESET_TOTP'`,
      [profile.id]
    );

    try {
      const director = request.agent(app);
      await director.get('/login');
      const login = await director.post('/login').type('form').send({
        username: 'director',
        password: 'password',
        login_intent: 'manual'
      });
      expect(login.headers.location).toBe('/verify-2fa');

      const verification = await director.get('/verify-2fa');
      expect(verification.status).toBe(200);
      expect(verification.text).toContain('class="auth auth-challenge"');
      expect(verification.text).toContain('/static/img/auth-2fa-community-1.webp');
      expect(verification.text).toContain('/static/img/auth-2fa-community-2.webp');
      expect(verification.text).not.toContain('<nav class="sidebar"');
      expect(verification.text).not.toContain('class="bottom-tabs"');

      const blockedSetup = await director.get('/setup-2fa');
      expect(blockedSetup.status).toBe(302);
      expect(blockedSetup.headers.location).toBe('/verify-2fa');

      const rejectedReset = await director.post('/reset-2fa').type('form').send({ password: 'wrong-password' });
      expect(rejectedReset.status).toBe(401);

      const reset = await director.post('/reset-2fa').type('form').send({ password: 'password' });
      expect(reset.status).toBe(200);
      expect(reset.text).toContain('Replace Authenticator');
      expect(reset.text).toContain('/static/img/auth-2fa-community-1.webp');
      expect(reset.text).toContain('/static/img/auth-2fa-community-2.webp');
      expect(reset.text).not.toContain('<nav class="sidebar"');

      const match = reset.text.match(/id="totp-manual-key"[^>]*>([^<]+)</);
      expect(match?.[1]).toBeTruthy();
      const secret = match[1].trim();
      const token = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate();
      const completed = await director.post('/setup-2fa').type('form').send({ token });
      expect(completed.status).toBe(302);
      expect(completed.headers.location).toBe('/dashboard');

      const overview = await director.get('/dashboard');
      expect(overview.status).toBe(200);
      expect(overview.text).toContain('Executive overview');
    } finally {
      await authQuery(
        'UPDATE profiles SET totp_secret = $1, totp_enabled = TRUE WHERE id = $2',
        [profile.totp_secret, profile.id]
      );
      const currentAuditRows = await authQuery(
        `SELECT id FROM audit_log WHERE actor_id = $1 AND action = 'RESET_TOTP'`,
        [profile.id]
      );
      const existingIds = new Set(previousAuditRows.rows.map(row => row.id));
      const testAuditIds = currentAuditRows.rows
        .map(row => row.id)
        .filter(id => !existingIds.has(id));
      if (testAuditIds.length) {
        await authQuery('DELETE FROM audit_log WHERE id = ANY($1::uuid[])', [testAuditIds]);
      }
    }
  });
});
