import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { authenticateTestUser } from './auth-helper.js';
import { authQueryOne } from '../../src/db/connection';

describe('Fee payment wizard confirmation', () => {
  it('records once, returns an explicit receipt confirmation, and replays safely', async () => {
    const accountant = await authenticateTestUser('accountant');
    const learner = await authQueryOne(
      `SELECT id FROM learners WHERE status = 'active' ORDER BY admission_no LIMIT 1`
    );
    expect(learner).toBeTruthy();

    const wizardInstance = randomUUID();
    const today = new Date().toISOString().slice(0, 10);
    const before = await authQueryOne('SELECT COUNT(*)::int AS count FROM payments WHERE learner_id = $1', [learner.id]);
    const stepBase = { _wizard_flow: 'fee-payment', _wizard_instance: wizardInstance, learner_id: learner.id };
    const paymentFields = {
      ...stepBase,
      amount: '125',
      method: 'cash',
      payment_date: today,
      fee_sections: ['tuition', 'food'],
      reference: 'WIZARD-RETRY-TEST'
    };

    const step1 = await accountant.post('/finance/payments/record/validate-step').set('Accept', 'application/json').type('form').send({ ...stepBase, _wizard_step: '1' });
    expect(step1.status).toBe(200);
    const step2 = await accountant.post('/finance/payments/record/validate-step').set('Accept', 'application/json').type('form').send({ ...paymentFields, _wizard_step: '2' });
    expect(step2.status).toBe(200);
    const step3 = await accountant.post('/finance/payments/record/validate-step').set('Accept', 'application/json').type('form').send({ ...paymentFields, _wizard_step: '3' });
    expect(step3.status).toBe(200);

    const confirm = () => accountant.post('/finance/payments/record').set('Accept', 'application/json').type('form').send(paymentFields);
    const first = await confirm();
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ ok: true });
    expect(first.body.receiptNo).toMatch(/^REC-\d{4}-\d{4}$/);
    expect(first.body.downloadUrl).toBe(`${first.body.receiptUrl}/pdf`);

    const retry = await confirm();
    expect(retry.status).toBe(200);
    expect(retry.body.receiptNo).toBe(first.body.receiptNo);
    const after = await authQueryOne('SELECT COUNT(*)::int AS count FROM payments WHERE learner_id = $1', [learner.id]);
    expect(Number(after.count)).toBe(Number(before.count) + 1);
  });
});
