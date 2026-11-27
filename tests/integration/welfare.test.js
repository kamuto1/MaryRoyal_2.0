import { authenticateTestUser } from './auth-helper.js';
/**
 * Stage B: Staff Welfare Savings Scheme Integration Tests
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

describe('Stage B: Staff Welfare Savings Scheme', () => {
  let directorUser;
  let headTeacherUser;
  let teacherUser;
  let staffUser;
  let devUser;
  let accountantUser;
  let learnerUser;
  let parentUser;

  let teacherMemberId;
  let staffMemberId;
  let directorMemberId;

  beforeAll(async () => {
    directorUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'director'`);
    headTeacherUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'headteacher'`);
    teacherUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'teacher'`);
    staffUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'staff'`);
    devUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'dev'`);
    accountantUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'accountant'`);
    learnerUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'learner'`);
    parentUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'parent'`);

    // Clean up any test welfare data
    await authQuery(`DELETE FROM welfare_approvals`);
    await authQuery(`DELETE FROM welfare_repayments`);
    await authQuery(`DELETE FROM welfare_loans`);
    await authQuery(`DELETE FROM welfare_applications`);
    await authQuery(`DELETE FROM welfare_contributions`);
    await authQuery(`DELETE FROM user_privileges`);
    await authQuery(`DELETE FROM welfare_members`);

    // Reset settings to default: loan_interest_rate = NULL
    await authQuery(`UPDATE welfare_settings SET value = NULL WHERE key = 'loan_interest_rate'`);
    await authQuery(`UPDATE welfare_settings SET value = '3000' WHERE key = 'max_advance_kes'`);
    await authQuery(`UPDATE welfare_settings SET value = '1' WHERE key = 'max_advance_outstanding'`);
    await authQuery(`UPDATE welfare_settings SET value = '60' WHERE key = 'loan_max_pct_contributions'`);

    // Enrol teacher, staff, and director as members
    const tm = await authQueryOne(
      `INSERT INTO welfare_members (user_id, enrolled_by) VALUES ($1, $2) RETURNING id`,
      [teacherUser.id, directorUser.id]
    );
    teacherMemberId = tm.id;

    const sm = await authQueryOne(
      `INSERT INTO welfare_members (user_id, enrolled_by) VALUES ($1, $2) RETURNING id`,
      [staffUser.id, directorUser.id]
    );
    staffMemberId = sm.id;

    const dm = await authQueryOne(
      `INSERT INTO welfare_members (user_id, enrolled_by) VALUES ($1, $2) RETURNING id`,
      [directorUser.id, directorUser.id]
    );
    directorMemberId = dm.id;
  });

  afterAll(async () => {
    // Clean up
    await authQuery(`DELETE FROM welfare_approvals`);
    await authQuery(`DELETE FROM welfare_repayments`);
    await authQuery(`DELETE FROM welfare_loans`);
    await authQuery(`DELETE FROM welfare_applications`);
    await authQuery(`DELETE FROM welfare_contributions`);
    await authQuery(`DELETE FROM user_privileges`);
    await authQuery(`DELETE FROM welfare_members`);
  });

  // -------------------------------------------------------------------------
  // 1. Role and Access Permissions
  // -------------------------------------------------------------------------
  describe('Permissions across roles', () => {
    it('Developer has no access to /welfare (403 or redirect)', async () => {
      const agent = await loginAs('dev');
      const res = await agent.get('/welfare');
      expect([403, 302]).toContain(res.status);
    });

    it('Developer has no access to /welfare/member (403)', async () => {
      const agent = await loginAs('dev');
      const res = await agent.get('/welfare/member');
      expect(res.status).toBe(403);
    });

    it('Learner has no access to /welfare or /welfare/member (403)', async () => {
      const agent = await loginAs('learner');
      const r1 = await agent.get('/welfare');
      const r2 = await agent.get('/welfare/member');
      expect(r1.status).toBe(403);
      expect(r2.status).toBe(403);
    });

    it('Parent has no access to /welfare or /welfare/member (403)', async () => {
      const agent = await loginAs('parent');
      const r1 = await agent.get('/welfare');
      const r2 = await agent.get('/welfare/member');
      expect(r1.status).toBe(403);
      expect(r2.status).toBe(403);
    });

    it('Director can access /welfare dashboard (200)', async () => {
      const agent = await loginAs('director');
      const res = await agent.get('/welfare');
      expect(res.status).toBe(200);
      expect(res.text).toContain('Welfare Scheme');
    });

    it('Member (teacher) can access /welfare/member (200)', async () => {
      const agent = await loginAs('teacher');
      const res = await agent.get('/welfare/member');
      expect(res.status).toBe(200);
      expect(res.text).toContain('My Account');
    });

    it('Teacher without privileges cannot access /welfare director dashboard (403)', async () => {
      const agent = await loginAs('teacher');
      const res = await agent.get('/welfare');
      expect(res.status).toBe(403);
    });

    it('Teacher without welfare_chair cannot access /welfare/approvals (403)', async () => {
      const agent = await loginAs('teacher');
      const res = await agent.get('/welfare/approvals');
      expect(res.status).toBe(403);
    });
  });

  // -------------------------------------------------------------------------
  // 2. Privileges and Auditing
  // -------------------------------------------------------------------------
  describe('Privilege Granting, Revocation, and Audit Trail', () => {
    it('Director grants "record_welfare" privilege to teacher; action is audited', async () => {
      const agent = await loginAs('director');
      const res = await agent
        .post(`/welfare/members/${teacherUser.id}/privilege`)
        .type('form')
        .send({ privilege: 'record_welfare', action: 'grant' });
      expect(res.status).toBe(302);

      const priv = await authQueryOne(
        `SELECT id FROM user_privileges WHERE user_id = $1 AND privilege = 'record_welfare' AND revoked_at IS NULL`,
        [teacherUser.id]
      );
      expect(priv).not.toBeNull();

      const audit = await authQueryOne(
        `SELECT action, table_name FROM audit_log WHERE action = 'GRANT_PRIVILEGE' AND table_name = 'user_privileges' ORDER BY created_at DESC LIMIT 1`
      );
      expect(audit).not.toBeNull();
      expect(audit.action).toBe('GRANT_PRIVILEGE');
    });

    it('Director grants "welfare_chair" privilege to staff member; action is audited', async () => {
      const agent = await loginAs('director');
      const res = await agent
        .post(`/welfare/members/${staffUser.id}/privilege`)
        .type('form')
        .send({ privilege: 'welfare_chair', action: 'grant' });
      expect(res.status).toBe(302);

      const staffAgent = await loginAs('staff');
      const appRes = await staffAgent.get('/welfare/approvals');
      expect(appRes.status).toBe(200);
    });

    it('Developer cannot grant privileges (403 or redirect)', async () => {
      const agent = await loginAs('dev');
      const res = await agent
        .post(`/welfare/members/${teacherUser.id}/privilege`)
        .type('form')
        .send({ privilege: 'welfare_chair', action: 'grant' });
      expect([403, 302]).toContain(res.status);
    });
  });

  // -------------------------------------------------------------------------
  // 3. Contributions and Sequential Receipts
  // -------------------------------------------------------------------------
  describe('Contributions and Sequential Receipts (WLF-YYYY-0001)', () => {
    it('Holder of record_welfare records contribution and receives sequential receipt', async () => {
      const agent = await loginAs('teacher');
      const res = await agent
        .post('/welfare/contribute')
        .type('form')
        .send({ member_id: teacherMemberId, amount: '5000', month: '2026-01-01' });
      expect(res.status).toBe(302);

      const contrib = await authQueryOne(
        `SELECT * FROM welfare_contributions WHERE member_id = $1 AND month = '2026-01-01'`,
        [teacherMemberId]
      );
      expect(contrib).not.toBeNull();
      expect(contrib.receipt_no).toMatch(/^WLF-2026-\d{4}$/);
      expect(parseFloat(contrib.amount)).toBe(5000);
    });

    it('Second contribution receives next sequential receipt WLF-2026-0002', async () => {
      const agent = await loginAs('teacher');
      const res = await agent
        .post('/welfare/contribute')
        .type('form')
        .send({ member_id: teacherMemberId, amount: '5000', month: '2026-02-01' });
      expect(res.status).toBe(302);

      const contrib = await authQueryOne(
        `SELECT * FROM welfare_contributions WHERE member_id = $1 AND month = '2026-02-01'`,
        [teacherMemberId]
      );
      expect(contrib).not.toBeNull();
      const first = await authQueryOne(
        `SELECT receipt_no FROM welfare_contributions WHERE member_id = $1 AND month = '2026-01-01'`, [teacherMemberId]
      );
      const firstSeq = parseInt(String(first.receipt_no).split('-').pop(), 10);
      expect(contrib.receipt_no).toBe(`WLF-2026-${String(firstSeq + 1).padStart(4, '0')}`);
    });

    it('Duplicate contribution for same member and month is rejected (unique constraint)', async () => {
      const agent = await loginAs('teacher');
      const res = await agent
        .post('/welfare/contribute')
        .type('form')
        .send({ member_id: teacherMemberId, amount: '3000', month: '2026-01-01' });
      expect(res.status).toBe(302);
      expect(decodeURIComponent(res.headers.location)).toContain('already exists');
    });
  });

  // -------------------------------------------------------------------------
  // 4. Scheme Rules & Application Limits
  // -------------------------------------------------------------------------
  describe('Scheme Limits & Business Rules', () => {
    it('Salary advance above KES 3,000 is refused', async () => {
      const agent = await loginAs('teacher');
      const res = await agent
        .post('/welfare/apply')
        .type('form')
        .send({ type: 'advance', amount: '3500', purpose: 'Emergency' });
      expect(res.status).toBe(302);
      expect(decodeURIComponent(res.headers.location)).toContain('Exceeds maximum advance');

      const app = await authQueryOne(
        `SELECT * FROM welfare_applications WHERE member_id = $1 AND amount = 3500`,
        [teacherMemberId]
      );
      expect(app).toBeNull();
    });

    it('Loan application is refused when interest rate is not set, naming the missing rule', async () => {
      const agent = await loginAs('teacher');
      const res = await agent
        .post('/welfare/apply')
        .type('form')
        .send({ type: 'loan', amount: '2000', purpose: 'School fees' });
      expect(res.status).toBe(302);
      expect(decodeURIComponent(res.headers.location)).toContain('Loan interest rate has not been set');
    });

    it('Loan application exceeding 60% of total contributions is refused', async () => {
      // Set interest rate first
      await authQuery(`UPDATE welfare_settings SET value = '0.10' WHERE key = 'loan_interest_rate'`);

      // Teacher has 10,000 in contributions. 60% = 6,000 max loan.
      const agent = await loginAs('teacher');
      const res = await agent
        .post('/welfare/apply')
        .type('form')
        .send({ type: 'loan', amount: '7000', purpose: 'Renovation' });
      expect(res.status).toBe(302);
      expect(decodeURIComponent(res.headers.location)).toContain('Exceeds maximum loan');

      // Reset interest rate to NULL per DEC-013 owner decision
      await authQuery(`UPDATE welfare_settings SET value = NULL WHERE key = 'loan_interest_rate'`);
    });

    it('Salary advance of KES 3,000 is accepted when valid', async () => {
      const agent = await loginAs('teacher');
      const res = await agent
        .post('/welfare/apply')
        .type('form')
        .send({ type: 'advance', amount: '3000', purpose: 'Family medical expense' });
      expect(res.status).toBe(302);
      expect(decodeURIComponent(res.headers.location)).toContain('submitted');

      const app = await authQueryOne(
        `SELECT * FROM welfare_applications WHERE member_id = $1 AND type = 'advance' AND amount = 3000`,
        [teacherMemberId]
      );
      expect(app).not.toBeNull();
      expect(app.status).toBe('pending');
    });

    it('Second advance while one is outstanding is refused', async () => {
      const agent = await loginAs('teacher');
      const res = await agent
        .post('/welfare/apply')
        .type('form')
        .send({ type: 'advance', amount: '1000', purpose: 'Another advance' });
      expect(res.status).toBe(302);
      expect(decodeURIComponent(res.headers.location)).toContain('already have an outstanding advance');
    });
  });

  // -------------------------------------------------------------------------
  // 5. Approvals Workflow (Two Approvers, Self-Approval Blocked, Decline Reason)
  // -------------------------------------------------------------------------
  describe('Approvals Workflow & Governance', () => {
    let testApp;

    beforeAll(async () => {
      // Create a fresh pending advance application specifically for approval testing
      testApp = await authQueryOne(
        `INSERT INTO welfare_applications (member_id, type, amount, purpose, status)
         VALUES ($1, 'advance', 2500, 'Urgent car repair', 'pending') RETURNING id`,
        [teacherMemberId]
      );
    });

    it('Applicant cannot approve their own application (403)', async () => {
      // Temporarily give teacher the chair privilege to test self-approval rejection
      await authQuery(
        `INSERT INTO user_privileges (user_id, privilege, granted_by) VALUES ($1, 'welfare_chair', $2)`,
        [teacherUser.id, directorUser.id]
      );

      const agent = await loginAs('teacher');
      const res = await agent.post(`/welfare/approvals/${testApp.id}/approve`);
      expect(res.status).toBe(403);
      expect(res.text).toContain('cannot approve your own application');

      // Remove the temporary privilege
      await authQuery(`DELETE FROM user_privileges WHERE user_id = $1 AND privilege = 'welfare_chair'`, [teacherUser.id]);
    });

    it('Decline requires a reason; empty reason is rejected', async () => {
      const chairAgent = await loginAs('staff'); // staff holds welfare_chair
      const res = await chairAgent
        .post(`/welfare/approvals/${testApp.id}/decline`)
        .type('form')
        .send({ reason: '' });
      expect(res.status).toBe(302);
      expect(decodeURIComponent(res.headers.location)).toContain('reason is required');
    });

    it('First approval by Welfare Chair leaves status as "pending" (requires 2 approvals)', async () => {
      const chairAgent = await loginAs('staff');
      const res = await chairAgent.post(`/welfare/approvals/${testApp.id}/approve`);
      expect(res.status).toBe(302);

      const app = await authQueryOne(`SELECT status FROM welfare_applications WHERE id = $1`, [testApp.id]);
      expect(app.status).toBe('pending');

      const count = await authQueryOne(
        `SELECT COUNT(*) AS cnt FROM welfare_approvals WHERE application_id = $1`,
        [testApp.id]
      );
      expect(parseInt(count.cnt, 10)).toBe(1);
    });

    it('Second approval by Director completes approval; status becomes "approved"', async () => {
      const directorAgent = await loginAs('director');
      const res = await directorAgent.post(`/welfare/approvals/${testApp.id}/approve`);
      expect(res.status).toBe(302);

      const app = await authQueryOne(`SELECT status FROM welfare_applications WHERE id = $1`, [testApp.id]);
      expect(app.status).toBe('approved');
    });
  });

  // -------------------------------------------------------------------------
  // 6. Data Isolation & Member Privacy
  // -------------------------------------------------------------------------
  describe('Data Privacy & Isolation', () => {
    it('Member sees only their own data on /welfare/member (no data from other members)', async () => {
      // Record a contribution for staff member
      await authQuery(
        `INSERT INTO welfare_contributions (member_id, amount, month, recorded_by, receipt_no)
         VALUES ($1, 2000, '2026-03-01', $2, 'WLF-2026-0099')`,
        [staffMemberId, directorUser.id]
      );

      const teacherAgent = await loginAs('teacher');
      const res = await teacherAgent.get('/welfare/member');
      expect(res.status).toBe(200);

      // Teacher should see their 10,000 total contributions, NOT staff's 2,000
      expect(res.text).toContain('10,000');
      expect(res.text).not.toContain('WLF-2026-0099');
    });
  });
});
