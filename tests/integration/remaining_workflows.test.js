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
    const admissionList = await director.get('/learners/admissions');
    expect(admissionList.status).toBe(200);
    expect(admissionList.text).toContain('Admission totals');
    expect(admissionList.text).toContain('Download all admission forms (ZIP)');
    const downloaded = await director.get(`/learners/${learner.id}/print-form.pdf`);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers['content-type']).toContain('application/pdf');
    expect(downloaded.headers['content-disposition']).toContain(`${learner.full_name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-admission-form.pdf`);
    const archive = await director.get('/learners/admission-forms.zip');
    expect(archive.status).toBe(200);
    expect(archive.headers['content-type']).toContain('application/zip');
    expect(archive.headers['content-disposition']).toContain('mary-royal-admission-forms.zip');
  });

  it('saves an admission draft before submitting and creates the learner account', async () => {
    const secretary = await authenticateTestUser('secretary');
    const classRow = await authQueryOne(`SELECT id FROM classes ORDER BY grade LIMIT 1`);
    const details = {
      full_name: 'Admission Submit Verification', class_id: classRow.id, dob: '2018-04-12', gender: 'female',
      residence: 'Obunga, Kisumu', guardian_name: 'Verification Guardian', guardian_phone: '0712345678',
      guardian_relationship: 'Parent'
    };
    const wizardForm = await secretary.get('/learners/admit');
    expect(wizardForm.status).toBe(200);
    expect(wizardForm.text).not.toContain('data-wizard-flow="admission"');
    expect(wizardForm.text).toContain('Save as Draft');
    const draft = await secretary.post('/learners/admit').set('Accept', 'application/json').type('form').send({ full_name: details.full_name, action: 'save_draft' });
    expect(draft.status).toBe(200);
    expect(draft.body.ok).toBe(true);
    const updatedDraft = await secretary.post('/learners/admit').set('Accept', 'application/json').type('form').send({ ...details, action: 'save_draft', draft_id: draft.body.draft_id });
    expect(updatedDraft.status).toBe(200);
    expect(updatedDraft.body.draft_id).toBe(draft.body.draft_id);
    const submitted = await secretary.post('/learners/admit').type('form').send({ ...details, action: 'submit', draft_id: draft.body.draft_id });
    expect(submitted.status).toBe(200);
    expect(submitted.text).toContain('Learner account created');
    const saved = await authQueryOne(`SELECT status FROM admissions WHERE id=$1`, [draft.body.draft_id]);
    expect(saved.status).toBe('approved');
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

  it('opens a class register preview before export details are selected', async () => {
    const secretary = await authenticateTestUser('secretary');
    const classRow = await authQueryOne(`SELECT id, name FROM classes ORDER BY grade LIMIT 1`);
    const learner = await authQueryOne(`SELECT full_name FROM learners WHERE class_id=$1 AND status='active' ORDER BY admission_no LIMIT 1`, [classRow.id]);
    const page = await secretary.get('/attendance/class-register').query({ class_id: classRow.id });
    expect(page.status).toBe(200);
    expect(page.text).toContain('Live register preview');
    expect(page.text).toContain(classRow.name);
    if (learner) expect(page.text).toContain(learner.full_name);
  });

  it('saves a class teacher assignment in the modal without a page redirect', async () => {
    const secretary = await authenticateTestUser('secretary');
    const classRow = await authQueryOne(`SELECT id FROM classes ORDER BY grade LIMIT 1`);
    const subject = await authQueryOne(`SELECT id FROM subjects ORDER BY name LIMIT 1`);
    const teacher = await authQueryOne(`SELECT id, full_name FROM profiles WHERE role='teacher' ORDER BY full_name LIMIT 1`);
    const response = await secretary.post(`/classes/${classRow.id}/assign-teacher`).set('Accept', 'application/json').type('form').send({ subject_id: subject.id, teacher_id: teacher.id });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ok: true, teacher_id: teacher.id, teacher_name: teacher.full_name });
  });

  it('validates multiple fee sections and records one payment across them', async () => {
    const accountant = await authenticateTestUser('accountant');
    const learner = await authQueryOne(`SELECT id FROM learners WHERE status='active' ORDER BY admission_no LIMIT 1`);
    const startingPaymentCount = await authQueryOne(`SELECT COUNT(*)::int AS count FROM payments WHERE learner_id=$1 AND amount=100`, [learner.id]);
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
      _wizard_flow: 'fee-payment', _wizard_instance: 'fee-flow-1', _wizard_step: '2', learner_id: learner.id, amount: '100', method: 'cash', payment_date: '2027-01-20', fee_sections: ['tuition', 'food']
    });
    expect(step.status).toBe(200);
    expect(step.body.ok).toBe(true);
    const review = await accountant.post('/finance/payments/record/validate-step').type('form').send({
      _wizard_flow: 'fee-payment', _wizard_instance: 'fee-flow-1', _wizard_step: '3', learner_id: learner.id,
      amount: '100', method: 'cash', payment_date: '2027-01-20', fee_sections: ['tuition', 'food']
    });
    expect(review.status).toBe(200);
    expect(review.body.ok).toBe(true);
    const recorded = await accountant.post('/finance/payments/record').type('form').send({
      _wizard_flow: 'fee-payment', _wizard_instance: 'fee-flow-1', learner_id: learner.id, learner_search: 'selected', amount: '100', method: 'cash', payment_date: '2027-01-20', fee_sections: ['tuition', 'food']
    });
    expect(recorded.status).toBe(302);
    expect(recorded.headers.location).toMatch(/^\/finance\/receipts\/[^?]+\?payment=confirmed$/);
    const receiptNo = recorded.headers.location.match(/\/finance\/receipts\/([^?]+)/)[1];
    const receipt = await accountant.get(`/finance/receipts/${receiptNo}?payment=confirmed`);
    expect(receipt.status).toBe(200);
    expect(receipt.text).toContain('Payment confirmed</strong>');
    expect(receipt.text).toContain('The official receipt is ready.');
    const paymentsList = await accountant.get('/finance/payments');
    const firstReceipt = paymentsList.text.match(/href="\/finance\/receipts\/([^"]+)"/);
    expect(firstReceipt && firstReceipt[1]).toBe(receiptNo);
    const payment = await authQueryOne(`SELECT fee_section FROM payments WHERE learner_id=$1 AND amount=100 ORDER BY created_at DESC LIMIT 1`, [learner.id]);
    expect(payment.fee_section).toBe('Tuition, Food');
    const replay = await accountant.post('/finance/payments/record').type('form').send({
      _wizard_flow: 'fee-payment', _wizard_instance: 'fee-flow-1', learner_id: learner.id,
      amount: '100', method: 'cash', payment_date: '2027-01-20', fee_sections: ['tuition', 'food']
    });
    expect(replay.status).toBe(400);
    const receiptPaymentCount = await authQueryOne(`SELECT COUNT(*)::int AS count FROM payments WHERE learner_id=$1 AND amount=100`, [learner.id]);
    expect(receiptPaymentCount.count).toBe(startingPaymentCount.count + 1);

    const recovery = await authenticateTestUser('accountant');
    const recoveredStep = await recovery.post('/finance/payments/record/validate-step').type('form').send({
      _wizard_flow: 'fee-payment', _wizard_instance: 'fee-recovery-1', _wizard_step: '2', learner_id: learner.id,
      amount: '100', method: 'cash', payment_date: '2027-01-20', fee_sections: ['tuition']
    });
    expect(recoveredStep.status).toBe(200);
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

  it('removes activity cards from every role dashboard and shows recent parent payments', async () => {
    for (const username of ['director', 'headteacher', 'deputy', 'seniorteacher', 'secretary', 'accountant', 'teacher', 'learner', 'parent', 'staff', 'dev']) {
      const agent = await authenticateTestUser(username);
      const page = await agent.get('/dashboard');
      expect(page.status, username).toBe(200);
      expect(page.text, username).not.toContain('Live school activity');
      expect(page.text, username).not.toContain('Payments today');
    }
    const parent = await authenticateTestUser('parent');
    const page = await parent.get('/dashboard');
    expect(page.text).toContain('Recent payments');
    expect(page.text).not.toContain('Pay with M-Pesa');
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

  it('downloads a payslip and returns to the payroll page the user left', async () => {
    const director = await authenticateTestUser('director');
    const staff = await authQueryOne(`SELECT id FROM profiles WHERE username='staff'`);
    const page = await director.get(`/payroll/${staff.id}/slip`).query({ return_to: '/payroll' });
    expect(page.status).toBe(200);
    expect(page.text).toContain('href="/payroll"');
    const file = await director.get(`/payroll/${staff.id}/slip.pdf`);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toContain('application/pdf');
    expect(file.headers['content-disposition']).toContain('rose-atieno-payslip.pdf');
  });
});
