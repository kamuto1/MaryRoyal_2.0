import { describe, expect, it } from 'vitest';
import { authenticateTestUser } from './auth-helper.js';
import { authQueryOne } from '../../src/db/connection';

describe('remaining learner, finance and parent workflows', () => {
  it('renders learner print views and returns a named admission archive', async () => {
    const director = await authenticateTestUser('director');
    const learner = await authQueryOne(`SELECT id,full_name,admission_no FROM learners WHERE status='active' ORDER BY admission_no LIMIT 1`);
    expect(learner).toBeTruthy();
    const slip = await director.get(`/learners/${learner.id}/print-slip`);
    expect(slip.status).toBe(200);
    expect(slip.text).toContain('Admission slip');
    const form = await director.get(`/learners/${learner.id}/print-form`);
    expect(form.status).toBe(200);
    expect(form.text).toContain('Learner admission form');
    expect(form.text).toContain(learner.full_name);
    const archive = await director.get('/learners/admission-forms.zip');
    expect(archive.status).toBe(200);
    expect(archive.headers['content-type']).toContain('application/zip');
    expect(archive.headers['content-disposition']).toContain('mary-royal-admission-forms.zip');
  });

  it('exports monthly finance report and daily receipts with correct file types', async () => {
    const accountant = await authenticateTestUser('accountant');
    const payment = await authQueryOne(`SELECT payment_date FROM payments ORDER BY payment_date DESC LIMIT 1`);
    const date = new Date(payment.payment_date).toISOString().slice(0, 10);
    const [year, month] = date.split('-');
    const report = await accountant.get(`/finance/reports/monthly/${year}/${month}/pdf`);
    expect(report.status).toBe(200);
    expect(report.headers['content-type']).toContain('application/pdf');
    expect(report.headers['content-disposition']).toContain(`Mary-Royal-Finance-${year}-${month}.pdf`);
    const archive = await accountant.get('/finance/payments/receipts.zip').query({ date });
    expect(archive.status).toBe(200);
    expect(archive.headers['content-type']).toContain('application/zip');
    expect(archive.headers['content-disposition']).toContain(`fee-receipts-${date}.zip`);
  });

  it('validates multiple fee sections and records one payment across them', async () => {
    const accountant = await authenticateTestUser('accountant');
    const learner = await authQueryOne(`SELECT id FROM learners WHERE status='active' ORDER BY admission_no LIMIT 1`);
    const bypass = await authenticateTestUser('accountant');
    const skipped = await bypass.post('/finance/payments/record').type('form').send({
      _wizard_flow: 'fee-payment', learner_id: learner.id, amount: '100', method: 'cash', payment_date: '2027-01-20', fee_sections: ['tuition']
    });
    expect(skipped.status).toBe(400);
    const first = await accountant.post('/finance/payments/record/validate-step').type('form').send({
      _wizard_flow: 'fee-payment', _wizard_instance: 'fee-flow-1', _wizard_step: '1', learner_id: learner.id
    });
    expect(first.status).toBe(200);
    const step = await accountant.post('/finance/payments/record/validate-step').type('form').send({
      _wizard_flow: 'fee-payment', _wizard_instance: 'fee-flow-1', _wizard_step: '2', amount: '100', method: 'cash', payment_date: '2027-01-20', fee_sections: ['tuition', 'food']
    });
    expect(step.status).toBe(200);
    expect(step.body.ok).toBe(true);
    const recorded = await accountant.post('/finance/payments/record').type('form').send({
      _wizard_flow: 'fee-payment', _wizard_instance: 'fee-flow-1', learner_id: learner.id, learner_search: 'selected', amount: '100', method: 'cash', payment_date: '2027-01-20', fee_sections: ['tuition', 'food']
    });
    expect(recorded.status).toBe(302);
    const payment = await authQueryOne(`SELECT fee_section FROM payments WHERE learner_id=$1 AND amount=100 ORDER BY created_at DESC LIMIT 1`, [learner.id]);
    expect(payment.fee_section).toBe('Tuition, Food');
  });

  it('opens the linked learner dashboard for a parent with report cards and payments', async () => {
    const parent = await authenticateTestUser('parent');
    const learner = await authQueryOne(`SELECT l.id FROM learners l JOIN learner_guardians lg ON lg.learner_id=l.id JOIN guardians g ON g.id=lg.guardian_id WHERE g.user_id=(SELECT id FROM profiles WHERE username='parent') ORDER BY l.admission_no LIMIT 1`);
    expect(learner).toBeTruthy();
    const view = await parent.get(`/dashboard/children/${learner.id}`);
    expect(view.status).toBe(200);
    expect(view.text).toContain('Report cards');
    expect(view.text).toContain('Attendance');
    expect(view.text).toContain('Fees and payments');
    expect(view.text).toContain('Pay now');
  });

  it('shows scheme and personal welfare totals to the Welfare Chair', async () => {
    const director = await authenticateTestUser('director');
    const chairUser = await authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`);
    await director.post(`/welfare/members/${chairUser.id}/privilege`).type('form').send({ privilege: 'welfare_chair', action: 'grant' });
    const chair = await authenticateTestUser('teacher');
    const page = await chair.get('/welfare/approvals');
    expect(page.status).toBe(200);
    expect(page.text).toContain('Scheme contributions');
    expect(page.text).toContain('My welfare account');
  });

  it('lets the Head Teacher approve a pending leave request', async () => {
    const applicant = await authQueryOne(`SELECT id FROM profiles WHERE username='staff'`);
    const request = await authQueryOne(
      `INSERT INTO leave_requests (staff_id,leave_type,start_date,end_date,reason,status)
       VALUES ($1,'personal','2027-02-01','2027-02-02','Family matter','pending') RETURNING id`, [applicant.id]
    );
    const headTeacher = await authenticateTestUser('headteacher');
    const response = await headTeacher.post(`/leave/${request.id}/decide`).type('form').send({ decision: 'approved' });
    expect(response.status).toBe(302);
    const saved = await authQueryOne(`SELECT status FROM leave_requests WHERE id=$1`, [request.id]);
    expect(saved.status).toBe('approved');
  });
});
