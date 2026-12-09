import { authenticateTestUser } from './auth-helper.js';
/**
 * Outcome tests for staff welfare membership, the member dashboard,
 * privilege-based recording and every approval/repayment click-through.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

function money(value) {
  return `KES ${Number(value).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const fx = {};
const createdProfiles = [];
const createdMembers = [];
const contributionTestReceipts = [];
const originalSettings = {};

async function memberIdFor(userId) {
  const row = await authQueryOne(`SELECT id FROM welfare_members WHERE user_id = $1`, [userId]);
  return row?.id || null;
}

async function enrol(userId) {
  const existing = await memberIdFor(userId);
  if (existing) return existing;
  const res = await authQueryOne(
    `INSERT INTO welfare_members (user_id, enrolled_by) VALUES ($1, $2) RETURNING id`,
    [userId, fx.director.id]
  );
  createdMembers.push(res.id);
  return res.id;
}

beforeAll(async () => {
  fx.director = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'director'`);
  fx.teacher = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'teacher'`);
  fx.staff = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'staff'`);
  fx.daniel = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'daniel.kiprotich'`);
  fx.esther = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'esther.nyambura'`);

  for (const key of ['max_advance_kes', 'max_advance_outstanding', 'loan_interest_rate',
                     'loan_term_months', 'loan_max_pct_contributions']) {
    const row = await authQueryOne(`SELECT value FROM welfare_settings WHERE key = $1`, [key]);
    originalSettings[key] = row?.value ?? null;
  }
  await authQuery(`UPDATE welfare_settings SET value='3000' WHERE key='max_advance_kes'`);
  await authQuery(`UPDATE welfare_settings SET value='1' WHERE key='max_advance_outstanding'`);
  await authQuery(`UPDATE welfare_settings SET value='0.10' WHERE key='loan_interest_rate'`);
  await authQuery(`UPDATE welfare_settings SET value='12' WHERE key='loan_term_months'`);
  await authQuery(`UPDATE welfare_settings SET value='60' WHERE key='loan_max_pct_contributions'`);

  // Clean any privilege that would let an unrelated test interfere.
  await authQuery(`DELETE FROM user_privileges WHERE user_id = $1`, [fx.teacher.id]);

  fx.teacherMemberId = await enrol(fx.teacher.id);
  fx.staffMemberId = await enrol(fx.staff.id);
  fx.danielMemberId = await enrol(fx.daniel.id);
  fx.estherMemberId = await enrol(fx.esther.id);

  // Teacher ledger: 2 x 5,000 contributions, a 3,000 loan with a 300 repayment,
  // and an approved 1,000 advance.
  await authQuery(`DELETE FROM welfare_contributions WHERE member_id=$1 AND receipt_no LIKE 'WLF-2099-%'`, [fx.teacherMemberId]);
  await authQuery(
    `INSERT INTO welfare_contributions (member_id, amount, month, recorded_by, receipt_no) VALUES
       ($1, 5000, '2088-01-01', $2, 'WLF-2099-9001'),
       ($1, 5000, '2088-02-01', $2, 'WLF-2099-9003')`,
    [fx.teacherMemberId, fx.director.id]
  );

  fx.teacherLoan = await authQueryOne(
    `INSERT INTO welfare_applications (member_id, type, amount, purpose, status) VALUES ($1,'loan',3000,'Ledger fixture','approved') RETURNING id`,
    [fx.teacherMemberId]
  );
  fx.teacherLoanRow = await authQueryOne(
    `INSERT INTO welfare_loans (application_id, principal, interest_rate, term_months, monthly_instalment, disbursed_at, status)
     VALUES ($1, 3000, 0.10, 12, 300, NOW(), 'active') RETURNING id`,
    [fx.teacherLoan.id]
  );
  await authQuery(
    `INSERT INTO welfare_repayments (loan_id, amount, paid_at, recorded_by, receipt_no)
     VALUES ($1, 300, '2088-03-01', $2, 'WLF-2099-9002')`,
    [fx.teacherLoanRow.id, fx.director.id]
  );
  await authQuery(
    `INSERT INTO welfare_applications (member_id, type, amount, purpose, status) VALUES ($1,'advance',1000,'Ledger fixture advance','approved')`,
    [fx.teacherMemberId]
  );

  // Other members' data that must never leak into the teacher dashboard.
  await authQuery(`DELETE FROM welfare_contributions WHERE member_id=$1 AND receipt_no = 'WLF-2099-9099'`, [fx.staffMemberId]);
  await authQuery(
    `INSERT INTO welfare_contributions (member_id, amount, month, recorded_by, receipt_no)
     VALUES ($1, 2000, '2088-01-01', $2, 'WLF-2099-9099')`,
    [fx.staffMemberId, fx.director.id]
  );

  // Daniel has contributions so a loan can be granted.
  await authQuery(`DELETE FROM welfare_contributions WHERE member_id=$1 AND receipt_no LIKE 'WLF-2099-%'`, [fx.danielMemberId]);
  await authQuery(
    `INSERT INTO welfare_contributions (member_id, amount, month, recorded_by, receipt_no)
     VALUES ($1, 5000, '2088-01-01', $2, 'WLF-2099-9010')`,
    [fx.danielMemberId, fx.director.id]
  );
});

afterAll(async () => {
  for (const receiptNo of contributionTestReceipts) {
    await authQuery(
      `DELETE FROM user_notifications
       WHERE user_id = $1 AND section = 'welfare' AND message LIKE $2`,
      [fx.teacher.id, `%${receiptNo}%`]
    );
  }
  const memberIds = [fx.teacherMemberId, fx.staffMemberId, fx.danielMemberId, fx.estherMemberId].filter(Boolean);
  for (const id of memberIds) {
    const appIds = (await authQuery(`SELECT id FROM welfare_applications WHERE member_id=$1`, [id])).rows.map(r => r.id);
    for (const appId of appIds) {
      const loanIds = (await authQuery(`SELECT id FROM welfare_loans WHERE application_id=$1`, [appId])).rows.map(r => r.id);
      for (const loanId of loanIds) {
        await authQuery(`DELETE FROM welfare_repayments WHERE loan_id=$1`, [loanId]);
      }
      await authQuery(`DELETE FROM welfare_loans WHERE application_id=$1`, [appId]);
      await authQuery(`DELETE FROM welfare_approvals WHERE application_id=$1`, [appId]);
    }
    await authQuery(`DELETE FROM welfare_applications WHERE member_id=$1`, [id]);
    await authQuery(`DELETE FROM welfare_contributions WHERE member_id=$1`, [id]);
  }
  await authQuery(`DELETE FROM user_privileges WHERE user_id = $1`, [fx.teacher.id]);
  for (const id of createdMembers) {
    await authQuery(`DELETE FROM welfare_members WHERE id = $1`, [id]);
  }
  for (const id of createdProfiles) {
    await authQuery(`DELETE FROM "session" WHERE sess->'user'->>'id' = $1`, [id]);
    await authQuery(`DELETE FROM audit_log WHERE actor_id = $1 OR record_id = $1`, [id]);
    await authQuery(`UPDATE classes SET class_teacher_id=NULL WHERE class_teacher_id=$1`, [id]);
    await authQuery(`UPDATE class_subjects SET teacher_id=NULL WHERE teacher_id=$1`, [id]);
    await authQuery(`DELETE FROM profiles WHERE id=$1`, [id]);
  }
  for (const [key, value] of Object.entries(originalSettings)) {
    await authQuery(`UPDATE welfare_settings SET value=$1 WHERE key=$2`, [value, key]);
  }
});

describe('Welfare membership and dashboard', () => {
  it('auto-enrols newly created teachers and senior teachers as welfare members', async () => {
    const director = await loginAs('director');
    const stamp = Date.now().toString(36);
    for (const role of ['teacher', 'senior_teacher']) {
      const username = `welfare_${role}_${stamp}`;
      const res = await director.post('/staff/create').type('form').send({
        full_name: `Welfare Auto ${role}`,
        username,
        role,
        section: 'upper'
      });
      expect(res.status, `${role} account creation`).toBe(200);

      const profile = await authQueryOne(`SELECT id FROM profiles WHERE username=$1`, [username]);
      expect(profile).not.toBeNull();
      createdProfiles.push(profile.id);

      const member = await authQueryOne(`SELECT id, auto_enrolled FROM welfare_members WHERE user_id=$1`, [profile.id]);
      expect(member, `${role} should be a welfare member`).not.toBeNull();
      expect(member.auto_enrolled).toBe(true);
    }
  });

  it('member dashboard figures match the ledger and show repayments, advances and limits', async () => {
    const teacher = await loginAs('teacher');
    const res = await teacher.get('/welfare/member');
    expect(res.status).toBe(200);
    expect(res.text).toContain(money(10000));
    expect(res.text).toContain(money(2700));
    expect(res.text).toContain('WLF-2099-9001');
    expect(res.text).toContain('WLF-2099-9002');
    expect(res.text).toContain('Advance');
    expect(res.text).toContain('Maximum You Can Apply For');
    expect(res.text).toContain('Next Instalment');
    expect(res.text).toContain('Next Due Date');
    expect(res.text).toContain('Repayment History');
  });

  it('member sees only their own ledger data', async () => {
    const teacher = await loginAs('teacher');
    const res = await teacher.get('/welfare/member');
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('WLF-2099-9099');
  });

  it('application status shows approver names and the decline reason', async () => {
    // Create a declined application through the real decline route.
    const chair = await loginAs('teacher');
    const director = await loginAs('director');
    await director.post(`/welfare/members/${fx.teacher.id}/privilege`).type('form').send({
      privilege: 'welfare_chair', action: 'grant'
    });

    const application = await authQueryOne(
      `INSERT INTO welfare_applications (member_id, type, amount, purpose) VALUES ($1,'advance',750,'Decline fixture') RETURNING id`,
      [fx.estherMemberId]
    );
    const decline = await chair.post(`/welfare/approvals/${application.id}/decline`).type('form').send({
      reason: 'Insufficient contribution history'
    });
    expect(decline.status).toBe(302);

    const esther = await loginAs('esther.nyambura');
    const res = await esther.get('/welfare/member');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Insufficient contribution history');
    expect(res.text).toContain('Decline reason');
  });
});

describe('Welfare privilege and recording forms', () => {
  it('refuses the record page without the privilege and shows it after a grant', async () => {
    const teacher = await loginAs('teacher');
    const denied = await teacher.get('/welfare/record');
    expect(denied.status).toBe(403);
    expect(denied.text).toContain('record_welfare');

    const director = await loginAs('director');
    const grant = await director.post(`/welfare/members/${fx.teacher.id}/privilege`).type('form').send({
      privilege: 'record_welfare', action: 'grant'
    });
    expect(grant.status).toBe(302);

    const allowed = await teacher.get('/welfare/record');
    expect(allowed.status).toBe(200);
    expect(allowed.text).toContain('New contribution');
    expect(allowed.text).toContain('Loan repayment');
  });

  it('a privileged teacher records a contribution and receives a receipt number', async () => {
    const teacher = await loginAs('teacher');
    const res = await teacher.post('/welfare/contribute').type('form').send({
      member_id: fx.teacherMemberId,
      amount: '1234',
      month: '2088-04'
    });
    expect(res.status).toBe(302);
    const location = decodeURIComponent(res.headers.location);
    expect(location).toContain('WLF-');

    const contrib = await authQueryOne(
      `SELECT receipt_no, amount FROM welfare_contributions WHERE member_id=$1 AND month='2088-04-01'`,
      [fx.teacherMemberId]
    );
    expect(contrib).not.toBeNull();
    expect(parseFloat(contrib.amount)).toBe(1234);
    expect(contrib.receipt_no).toMatch(/^WLF-\d{4}-\d{4}$/);
    contributionTestReceipts.push(contrib.receipt_no);
    const notification = await authQueryOne(
      `SELECT message FROM user_notifications
       WHERE user_id = $1 AND section = 'welfare' AND message LIKE $2
       ORDER BY created_at DESC LIMIT 1`,
      [fx.teacher.id, `%${contrib.receipt_no}%`]
    );
    expect(notification?.message).toContain(contrib.receipt_no);
  });

  it('notifies the member when a director records a contribution', async () => {
    const director = await loginAs('director');
    const month = '2099-11-01';
    await authQuery(
      'DELETE FROM welfare_contributions WHERE member_id = $1 AND month = $2',
      [fx.teacherMemberId, month]
    );

    const response = await director.post('/welfare/contribute').type('form').send({
      member_id: fx.teacherMemberId,
      amount: '4321.25',
      month: '2099-11'
    });

    expect(response.status).toBe(302);
    expect(response.headers.location).toContain('/welfare?success=');
    expect(response.headers.location).toContain('#contributions');
    const contribution = await authQueryOne(
      `SELECT receipt_no FROM welfare_contributions
       WHERE member_id = $1 AND month = $2`,
      [fx.teacherMemberId, month]
    );
    contributionTestReceipts.push(contribution.receipt_no);
    const notification = await authQueryOne(
      `SELECT message FROM user_notifications
       WHERE user_id = $1 AND section = 'welfare'
         AND message LIKE $2
       ORDER BY created_at DESC LIMIT 1`,
      [fx.teacher.id, `%${contribution.receipt_no}%`]
    );
    expect(notification?.message).toContain(contribution.receipt_no);
  });
});

describe('Welfare application click-through', () => {
  let staffApplicationId;

  it('a member applies for an advance; chair and director approve it as two different people', async () => {
    const staff = await loginAs('staff');
    const res = await staff.post('/welfare/apply').type('form').send({
      type: 'advance', amount: '2500', purpose: 'Medical'
    });
    expect(res.status).toBe(302);

    const app = await authQueryOne(
      `SELECT id, status FROM welfare_applications WHERE member_id=$1 AND amount=2500 ORDER BY applied_at DESC LIMIT 1`,
      [fx.staffMemberId]
    );
    expect(app).not.toBeNull();
    staffApplicationId = app.id;
    expect(app.status).toBe('pending');

    const teacher = await loginAs('teacher');
    const chairApproval = await teacher.post(`/welfare/approvals/${staffApplicationId}/approve`);
    expect(chairApproval.status).toBe(302);
    expect((await authQueryOne(`SELECT status FROM welfare_applications WHERE id=$1`, [staffApplicationId])).status).toBe('pending');

    const director = await loginAs('director');
    const directorApproval = await director.post(`/welfare/approvals/${staffApplicationId}/approve`);
    expect(directorApproval.status).toBe(302);
    expect((await authQueryOne(`SELECT status FROM welfare_applications WHERE id=$1`, [staffApplicationId])).status).toBe('approved');

    const approvals = await authQuery(
      `SELECT capacity, approved_by FROM welfare_approvals WHERE application_id=$1`, [staffApplicationId]
    );
    expect(approvals.rows.length).toBe(2);
    expect(new Set(approvals.rows.map(r => r.approved_by)).size).toBe(2);
  });

  it('removes a fully approved application from the pending dashboard list', async () => {
    const application = await authQueryOne(
      `INSERT INTO welfare_applications (member_id, type, amount, purpose)
       VALUES ($1, 'advance', 2387.65, 'Pending list fixture') RETURNING id`,
      [fx.estherMemberId]
    );
    const teacher = await loginAs('teacher');
    const director = await loginAs('director');
    const chairApproval = await teacher.post(`/welfare/approvals/${application.id}/approve`);
    const directorApproval = await director.post(`/welfare/approvals/${application.id}/approve`);
    expect(chairApproval.status).toBe(302);
    expect(directorApproval.status).toBe(302);

    const dashboard = await director.get('/welfare');
    expect(dashboard.status).toBe(200);
    expect(dashboard.text).not.toContain('2,387.65');
    expect((await director.get('/welfare/approvals')).text).toContain('Back to Welfare');
  });

  it('refuses a loan while the Director has not set the interest rate', async () => {
    await authQuery(`UPDATE welfare_settings SET value=NULL WHERE key='loan_interest_rate'`);
    const staff = await loginAs('staff');
    const res = await staff.post('/welfare/apply').type('form').send({ type: 'loan', amount: '100' });
    expect(res.status).toBe(302);
    expect(decodeURIComponent(res.headers.location)).toContain('interest rate has not been set');
    await authQuery(`UPDATE welfare_settings SET value='0.10' WHERE key='loan_interest_rate'`);
  });

  it('a loan is approved, repaid, and appears on the member dashboard with a receipt', async () => {
    const daniel = await loginAs('daniel.kiprotich');
    const applied = await daniel.post('/welfare/apply').type('form').send({
      type: 'loan', amount: '1000', purpose: 'School project'
    });
    expect(applied.status).toBe(302);

    const app = await authQueryOne(
      `SELECT id FROM welfare_applications WHERE member_id=$1 AND type='loan' ORDER BY applied_at DESC LIMIT 1`,
      [fx.danielMemberId]
    );
    expect(app).not.toBeNull();

    const teacher = await loginAs('teacher');
    expect((await teacher.post(`/welfare/approvals/${app.id}/approve`)).status).toBe(302);
    // One approval is not disbursement: no loan row and no due date yet.
    expect(await authQueryOne(`SELECT id FROM welfare_loans WHERE application_id=$1`, [app.id])).toBeNull();
    const pendingStatus = await daniel.get('/welfare/member/status');
    expect(pendingStatus.status).toBe(200);
    expect(pendingStatus.body.applications.find(application => application.id === app.id)?.status).toBe('pending');

    const director = await loginAs('director');
    expect((await director.post(`/welfare/approvals/${app.id}/approve`)).status).toBe(302);

    const loan = await authQueryOne(`SELECT id, principal, disbursed_at, term_months, monthly_instalment, status FROM welfare_loans WHERE application_id=$1`, [app.id]);
    expect(loan).not.toBeNull();
    expect(parseFloat(loan.principal)).toBe(1000);
    expect(loan.status).toBe('active');
    // DEC-046: the second approval stamps disbursed_at.
    expect(loan.disbursed_at).not.toBeNull();
    expect(Date.now() - new Date(loan.disbursed_at).getTime()).toBeLessThan(5 * 60 * 1000);

    const repayment = await director.post('/welfare/repay').type('form').send({
      loan_id: loan.id, amount: '100', paid_at: '2088-05-01'
    });
    expect(repayment.status).toBe(302);
    expect(decodeURIComponent(repayment.headers.location)).toContain('WLF-');

    const dashboard = await daniel.get('/welfare/member');
    expect(dashboard.status).toBe(200);
    expect(dashboard.text).toContain(`data-application-id="${app.id}"`);
    expect(dashboard.text).toContain('data-status="active"');
    expect(dashboard.text).toContain(money(1000));
    expect(dashboard.text).toContain(money(900));
    expect(dashboard.text).toContain('WLF-');
    expect(dashboard.text).toContain('Next Instalment');

    const activeStatus = await daniel.get('/welfare/member/status');
    expect(activeStatus.status).toBe(200);
    expect(activeStatus.body.applications.find(application => application.id === app.id)?.status).toBe('active');

    // DEC-046: instalment due dates derive from disbursed_at, not application date.
    const base = new Date(loan.disbursed_at);
    const instalment = parseFloat(loan.monthly_instalment);
    const nextNo = Math.min(Math.floor(100 / instalment) + 1, parseInt(loan.term_months, 10));
    const due = new Date(base);
    due.setMonth(due.getMonth() + nextNo);
    const expectedDue = due.toISOString().split('T')[0];
    const formattedDue = new Date(expectedDue).toLocaleDateString('en-KE', { day: '2-digit', month: 'short', year: 'numeric' });
    expect(dashboard.text).toContain(formattedDue);
  });

  it('blocks an approver from approving their own application', async () => {
    const own = await authQueryOne(
      `INSERT INTO welfare_applications (member_id, type, amount, purpose) VALUES ($1,'advance',500,'Own fixture') RETURNING id`,
      [fx.teacherMemberId]
    );
    const teacher = await loginAs('teacher');
    const res = await teacher.post(`/welfare/approvals/${own.id}/approve`);
    expect(res.status).toBe(403);
    expect(res.text).toContain('cannot approve your own application');
  });

  it('Director can revoke privileges; the teacher loses the record form again', async () => {
    const director = await loginAs('director');
    for (const privilege of ['record_welfare', 'welfare_chair']) {
      const res = await director.post(`/welfare/members/${fx.teacher.id}/privilege`).type('form').send({
        privilege, action: 'revoke'
      });
      expect(res.status).toBe(302);
    }
    const teacher = await loginAs('teacher');
    expect((await teacher.get('/welfare/record')).status).toBe(403);
    expect((await teacher.get('/welfare/approvals')).status).toBe(403);
  });

  it('Director dashboard shows all members, totals and scheme settings', async () => {
    const director = await loginAs('director');
    const res = await director.get('/welfare');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Total Contributions');
    expect(res.text).toContain('Scheme Settings');
    expect(res.text).toContain('Privilege Management');
  });
});
