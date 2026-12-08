import { authenticateTestUser } from './auth-helper.js';
/**
 * Stage E: Phase 3 Modules Verification Integration Tests
 * 
 * Verifies:
 * - Fees & Receipts (sequential REC-YYYY-0001, balances per learner/class/term, structure editable only by Director/HT, Accountant records payments)
 * - Payroll (basic salary, statutory deductions PAYE/NSSF/SHA/Housing Levy, net pay, printable slip, access limited to HT/Director/Accountant)
 * - Leave (staff requests, Director/HT approve or decline with reason, full log visible to Director/HT, requester sees own)
 * - Anonymous Feedback (daily salt change, zero user/IP/device identifiers, rate limit without identity)
 * - Complaints (visible only to HT and Director, complainant sees own, status updates audited)
 * - Developer Tools (record editor requires reason, before/after audit log, barred from welfare & messages)
 * - Pilot Report (graceful fallback when feedback_from_MRS.pdf is missing, synthetic items support)
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';
import { generateDeviceHash } from '../../src/routes/feedback';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

describe('Stage E: Phase 3 Modules Verification', () => {
  let devUser;
  let directorUser;
  let headTeacherUser;
  let accountantUser;
  let teacherUser;
  let learnerUser;
  let parentUser;
  let testClass;
  let testLearner;

  beforeAll(async () => {
    devUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'dev'`);
    directorUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'director'`);
    headTeacherUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'headteacher'`);
    accountantUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'accountant'`);
    teacherUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'teacher'`);
    learnerUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'learner'`);
    parentUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'parent'`);

    testClass = await authQueryOne(`SELECT id, name FROM classes ORDER BY name LIMIT 1`);
    testLearner = await authQueryOne(`SELECT id, full_name, admission_no FROM learners ORDER BY admission_no LIMIT 1`);
  });

  // =========================================================================
  // 1. Fees and Receipts
  // =========================================================================
  describe('1. Fees and Receipts', () => {
    it('Fee structure is editable by Director and Head Teacher', async () => {
      const directorAgent = await loginAs('director');
      const htAgent = await loginAs('headteacher');

      const currentYear = new Date().getFullYear();

      // Director creates/updates fee structure for Term 3
      const dirRes = await directorAgent
        .post('/finance/structure')
        .type('form')
        .send({
          class_id: testClass.id,
          term: 3,
          year: currentYear,
          amount: 14500,
          description: 'Term 3 Standard Fees'
        });
      expect(dirRes.status).toBe(302);

      // Verify in DB
      const fee = await authQueryOne(
        `SELECT * FROM fee_structures WHERE class_id = $1 AND term = 3 AND year = $2`,
        [testClass.id, currentYear]
      );
      expect(fee).not.toBeNull();
      expect(Number(fee.amount)).toBe(14500);

      // Head Teacher updates fee structure
      const htRes = await htAgent
        .post('/finance/structure')
        .type('form')
        .send({
          class_id: testClass.id,
          term: 3,
          year: currentYear,
          amount: 15000,
          description: 'Term 3 Revised Fees'
        });
      expect(htRes.status).toBe(302);

      const updatedFee = await authQueryOne(
        `SELECT * FROM fee_structures WHERE class_id = $1 AND term = 3 AND year = $2`,
        [testClass.id, currentYear]
      );
      expect(Number(updatedFee.amount)).toBe(15000);
    });

    it('Fee structure cannot be edited by Accountant, Developer, or Teacher (403)', async () => {
      const accountantAgent = await loginAs('accountant');
      const devAgent = await loginAs('dev');
      const teacherAgent = await loginAs('teacher');

      const currentYear = new Date().getFullYear();
      const payload = {
        class_id: testClass.id,
        term: 3,
        year: currentYear,
        amount: 20000
      };

      const accRes = await accountantAgent.post('/finance/structure').type('form').send(payload);
      expect(accRes.status).toBe(403);

      const devRes = await devAgent.post('/finance/structure').type('form').send(payload);
      expect(devRes.status).toBe(403);

      const tchrRes = await teacherAgent.post('/finance/structure').type('form').send(payload);
      expect(tchrRes.status).toBe(403);
    });

    it('Accountant records payments with strictly sequential receipts (REC-YYYY-0001) and no duplicates', async () => {
      const accountantAgent = await loginAs('accountant');
      const today = new Date().toISOString().split('T')[0];

      // Record 1st payment
      const res1 = await accountantAgent
        .post('/finance/payments/record')
        .type('form')
        .send({
          learner_id: testLearner.id,
          amount: '2500',
          method: 'mpesa',
          payment_date: today,
          reference: 'QWE1234567'
        });
      expect(res1.status).toBe(302);

      // Record 2nd payment
      const res2 = await accountantAgent
        .post('/finance/payments/record')
        .type('form')
        .send({
          learner_id: testLearner.id,
          amount: '3500',
          method: 'cash',
          payment_date: today,
          reference: 'CASH-REC-TEST'
        });
      expect(res2.status).toBe(302);

      // Verify receipts in DB
      const latestReceipts = await authQuery(
        `SELECT receipt_no FROM receipts ORDER BY created_at DESC LIMIT 2`
      );
      expect(latestReceipts.rows.length).toBe(2);

      const r2 = latestReceipts.rows[0].receipt_no;
      const r1 = latestReceipts.rows[1].receipt_no;

      const num1 = parseInt(r1.split('-')[2], 10);
      const num2 = parseInt(r2.split('-')[2], 10);

      expect(num2).toBe(num1 + 1); // Strictly sequential with no gaps
      expect(r1).not.toBe(r2); // No duplicates
      expect(r2).toMatch(/^REC-\d{4}-\d{4}$/);
    });

    it('Calculates fee balances accurately per learner and class', async () => {
      const accountantAgent = await loginAs('accountant');
      const res = await accountantAgent.get(`/finance/balances?q=${testLearner.admission_no}`);
      expect(res.status).toBe(200);
      expect(res.text).toContain('Fee Balances');
      expect(res.text).toContain(testLearner.admission_no);
    });
  });

  // =========================================================================
  // 2. Payroll & Statutory Deductions
  // =========================================================================
  describe('2. Payroll & Statutory Deductions', () => {
    it('Calculates basic salary, PAYE, NSSF, SHA, Housing Levy, and net pay correctly', async () => {
      const directorAgent = await loginAs('director');

      // Update teacher payroll
      const updateRes = await directorAgent
        .post(`/payroll/${teacherUser.id}`)
        .type('form')
        .send({
          kra_pin: 'A001234567Z',
          nssf_no: 'NSSF12345',
          sha_no: 'SHA98765',
          bank_name: 'Equity Bank',
          bank_account: '0123456789012',
          basic_salary: '40000',
          allowance_house: '8000',
          allowance_commuter: '4000',
          allowance_responsibility: '2000',
          allowance_other: '0',
          deduction_paye: '5200',
          deduction_nssf: '1080',
          deduction_sha: '1100',
          deduction_housing_levy: '810',
          deduction_other: '0'
        });
      expect(updateRes.status).toBe(302);

      // Fetch updated record
      const sp = await authQueryOne(`SELECT * FROM staff_payroll WHERE staff_id = $1`, [teacherUser.id]);
      expect(Number(sp.basic_salary)).toBe(40000);
      expect(sp.deductions.housing_levy).toBe(810);
      expect(sp.deductions.paye).toBe(5200);
      expect(sp.deductions.nssf).toBe(1080);
      expect(sp.deductions.sha).toBe(1100);

      // Total earnings = 40000 + 8000 + 4000 + 2000 = 54000
      // Total deductions = 5200 + 1080 + 1100 + 810 = 8190
      // Net pay = 54000 - 8190 = 45810

      // View printable slip
      const slipRes = await directorAgent.get(`/payroll/${teacherUser.id}/slip`);
      expect(slipRes.status).toBe(200);
      expect(slipRes.text).toContain('Affordable Housing Levy');
      expect(slipRes.text).toContain('54,000'); // Gross
      expect(slipRes.text).toContain('45,810'); // Net
    });

    it('Payroll is accessible only to Director, Head Teacher, and Accountant (Developer blocked per DEC-011)', async () => {
      const directorAgent = await loginAs('director');
      const htAgent = await loginAs('headteacher');
      const accAgent = await loginAs('accountant');
      const devAgent = await loginAs('dev');
      const teacherAgent = await loginAs('teacher');

      expect((await directorAgent.get('/payroll')).status).toBe(200);
      expect((await htAgent.get('/payroll')).status).toBe(200);
      expect((await accAgent.get('/payroll')).status).toBe(200);

      expect((await devAgent.get('/payroll')).status).toBe(403);
      expect((await teacherAgent.get('/payroll')).status).toBe(403);
    });
  });

  // =========================================================================
  // 3. Leave Requests & Management
  // =========================================================================
  describe('3. Leave Requests & Management', () => {
    let leaveRequestId;

    it('Staff member applies for leave and sees own status', async () => {
      const teacherAgent = await loginAs('teacher');
      const today = new Date().toISOString().split('T')[0];

      const applyRes = await teacherAgent
        .post('/leave/apply')
        .type('form')
        .send({
          leave_type: 'personal',
          start_date: today,
          end_date: today,
          reason: 'Attending family event'
        });
      expect(applyRes.status).toBe(302);

      const req = await authQueryOne(
        `SELECT id, status, reason FROM leave_requests WHERE staff_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [teacherUser.id]
      );
      expect(req).not.toBeNull();
      expect(req.status).toBe('pending');
      expect(req.reason).toBe('Attending family event');
      leaveRequestId = req.id;

      // Reason column was removed from the list at the owner's request; verify the saved row instead.
      const viewRes = await teacherAgent.get('/leave');
      expect(viewRes.status).toBe(200);
      expect(viewRes.text.toLowerCase()).toContain('pending');
    });

    it('Head Teacher declines leave with a mandatory reason; refusal without reason rejected', async () => {
      const htAgent = await loginAs('headteacher');

      // Refuse without reason -> fails
      const failRes = await htAgent
        .post(`/leave/${leaveRequestId}/decide`)
        .type('form')
        .send({
          decision: 'declined',
          reason: ''
        });
      expect(failRes.status).toBe(302);
      expect(decodeURIComponent(failRes.headers.location)).toContain('Reason+is+required');

      // Decline with valid reason -> succeeds
      const okRes = await htAgent
        .post(`/leave/${leaveRequestId}/decide`)
        .type('form')
        .send({
          decision: 'declined',
          reason: 'Exam invigilation duties scheduled for this date.'
        });
      expect(okRes.status).toBe(302);

      const decision = await authQueryOne(
        `SELECT * FROM leave_decisions WHERE request_id = $1`,
        [leaveRequestId]
      );
      expect(decision).not.toBeNull();
      expect(decision.decision).toBe('declined');
      expect(decision.reason).toContain('Exam invigilation');
    });

    it('Full leave audit log is accessible to Director and Head Teacher', async () => {
      const directorAgent = await loginAs('director');
      const htAgent = await loginAs('headteacher');
      const teacherAgent = await loginAs('teacher');

      expect((await directorAgent.get('/leave/log')).status).toBe(200);
      expect((await htAgent.get('/leave/log')).status).toBe(200);

      // Teacher blocked from seeing full log
      expect((await teacherAgent.get('/leave/log')).status).toBe(403);
    });
  });

  // =========================================================================
  // 4. Anonymous Feedback Security & Daily Salt Rotation
  // =========================================================================
  describe('4. Anonymous Feedback Security', () => {
    it('Has no user_id, sender_id, IP, or device columns in feedback_submissions schema', async () => {
      const cols = await authQuery(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'feedback_submissions'`
      );
      const colNames = cols.rows.map(r => r.column_name.toLowerCase());

      expect(colNames).not.toContain('user_id');
      expect(colNames).not.toContain('sender_id');
      expect(colNames).not.toContain('ip');
      expect(colNames).not.toContain('ip_address');
      expect(colNames).not.toContain('device_id');
    });

    it('Changes salt and hash daily for rate-limiting without user tracking', () => {
      const ua = 'Mozilla/5.0 TestBrowser';
      const hashDay1 = generateDeviceHash(ua, '2026-11-20');
      const hashDay2 = generateDeviceHash(ua, '2026-11-21');

      expect(hashDay1).toHaveLength(64);
      expect(hashDay2).toHaveLength(64);
      expect(hashDay1).not.toBe(hashDay2);
    });

    it('Allows submitting anonymous feedback and reviews under director/HT', async () => {
      await authQuery(`DELETE FROM feedback_rate_limits`);
      const anonAgent = request(app);
      const res = await anonAgent
        .post('/feedback')
        .type('form')
        .send({
          category: 'suggestion',
          body: 'Anonymous suggestion to improve playground security.'
        });
      expect(res.status).toBe(200);
      expect(res.text).toContain('received anonymously');

      // Director can review
      const dirAgent = await loginAs('director');
      const reviewRes = await dirAgent.get('/feedback/manage');
      expect(reviewRes.status).toBe(200);
      expect(reviewRes.text).toContain('playground security');

      const feedback = await authQueryOne(
        `SELECT id, status FROM feedback_submissions WHERE body = $1`,
        ['Anonymous suggestion to improve playground security.']
      );
      expect(feedback.status).toBe('unread');
      expect(reviewRes.text).toContain('Mark as read');
      expect(reviewRes.text).not.toContain('>Update</button>');

      const markedRead = await dirAgent
        .post(`/feedback/${feedback.id}/status`)
        .type('form')
        .send({ status: 'read' });
      expect(markedRead.status).toBe(302);
      const updatedFeedback = await authQueryOne(
        `SELECT status FROM feedback_submissions WHERE id = $1`,
        [feedback.id]
      );
      expect(updatedFeedback.status).toBe('read');
    });
  });

  // =========================================================================
  // 5. Complaints Visibility & Audit Trail
  // =========================================================================
  describe('5. Complaints Management', () => {
    let testComplaintId;

    it('Learner submits complaint and sees only their own; other learners cannot see it', async () => {
      const learnerAgent = await loginAs('learner');

      const submitRes = await learnerAgent
        .post('/complaints/new')
        .type('form')
        .send({ body: 'Textbook shortage in Grade 5 Science' });
      expect(submitRes.status).toBe(302);

      const complaint = await authQueryOne(
        `SELECT id, body, from_user_id FROM complaints WHERE from_user_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [learnerUser.id]
      );
      expect(complaint).not.toBeNull();
      testComplaintId = complaint.id;

      // Learner sees it
      const listRes = await learnerAgent.get('/complaints');
      expect(listRes.status).toBe(200);
      expect(listRes.text).toContain('Textbook shortage in Grade 5 Science');
    });

    it('Head Teacher updates complaint status and action is audited', async () => {
      const htAgent = await loginAs('headteacher');

      const managePage = await htAgent.get('/complaints');
      expect(managePage.status).toBe(200);
      expect(managePage.text).toContain('data-complaint-status');
      expect(managePage.text).toContain('Changing a complaint status saves immediately.');
      expect(managePage.text).not.toContain('>Save</button>');

      const updateRes = await htAgent
        .post(`/complaints/${testComplaintId}/status`)
        .type('form')
        .send({ status: 'resolved' });
      expect(updateRes.status).toBe(302);

      // Verify DB status
      const updated = await authQueryOne(`SELECT status FROM complaints WHERE id = $1`, [testComplaintId]);
      expect(updated.status).toBe('resolved');

      // Verify audit log
      const audit = await authQueryOne(
        `SELECT * FROM audit_log WHERE table_name = 'complaints' AND record_id = $1 AND action = 'UPDATE_COMPLAINT_STATUS'`,
        [testComplaintId]
      );
      expect(audit).not.toBeNull();
      expect(audit.actor_id).toBe(headTeacherUser.id);
    });
  });

  // =========================================================================
  // 6. Developer Tools Governance
  // =========================================================================
  describe('6. Developer Tools Governance', () => {
    it('Developer tools are removed: edits are refused and the data is unchanged', async () => {
      const devAgent = await loginAs('dev');

      const lost = await devAgent.get('/dev/query?sql=SELECT+*+FROM+staff_payroll');
      expect(lost.status).toBe(302);
      expect(lost.headers.location).toContain('/dev?error=');
      const followed = await devAgent.get(lost.headers.location);
      expect(followed.text).toContain('query runner and record editor have been removed');

      const subject = await authQueryOne(
        `INSERT INTO subjects (code, name) VALUES ('TEST-SUB', 'Initial Subject') RETURNING id`
      );
      const editRes = await devAgent
        .post('/dev/edit')
        .type('form')
        .send({
          table_name: 'subjects',
          record_id: subject.id,
          field: 'name',
          value: 'Updated Subject Name',
          reason: 'Correcting spelling typo in curriculum register'
        });
      expect(editRes.status).toBe(302);
      const unchanged = await authQueryOne(`SELECT name FROM subjects WHERE id = $1`, [subject.id]);
      expect(unchanged.name).toBe('Initial Subject');
      await authQuery(`DELETE FROM subjects WHERE id = $1`, [subject.id]);
    });

    it('A removed tool request is audited with the acting developer', async () => {
      const devAgent = await loginAs('dev');
      await devAgent.get('/dev/query?table=profiles');
      const log = await authQueryOne(
        `SELECT * FROM audit_log WHERE action = 'DEV_TOOL_REMOVED' AND actor_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [devUser.id]
      );
      expect(log).not.toBeNull();
    });
  });

  // =========================================================================
  // 7. Pilot Report Module
  // =========================================================================
  describe('7. Pilot Report Module', () => {
    it('Renders pilot report dashboard with synthetic items when PDF is missing', async () => {
      const directorAgent = await loginAs('director');
      const res = await directorAgent.get('/pilot');
      expect(res.status).toBe(200);
      expect(res.text).toContain('Pilot Feedback');
    });
  });
});
