import { describe, expect, it } from 'vitest';
import { authenticateTestUser } from './auth-helper.js';
import { authQueryOne } from '../../src/db/connection';

describe('Payment learner search', () => {
  it('renders searchable active learners and keeps a valid selection after validation errors', async () => {
    const accountant = await authenticateTestUser('accountant');
    const learner = await authQueryOne(
      `SELECT id, admission_no, full_name
       FROM learners
       WHERE status = 'active'
       ORDER BY admission_no
       LIMIT 1`
    );
    expect(learner).toBeTruthy();

    const page = await accountant.get('/finance/payments/record');
    expect(page.status).toBe(200);
    expect(page.text).toContain('id="learner_search"');
    expect(page.text).toContain('list="learner-options"');
    expect(page.text).toContain(`data-learner-id="${learner.id}"`);
    expect(page.text).toMatch(/id="payment_date"[^>]*value="\d{4}-\d{2}-\d{2}"/);

    const invalidAmount = await accountant.post('/finance/payments/record').type('form').send({
      learner_id: learner.id,
      amount: '0',
      method: 'mpesa',
      payment_date: '2026-06-01',
      fee_section: 'tuition'
    });
    expect(invalidAmount.status).toBe(200);
    expect(invalidAmount.text).toContain(`id="learner_id" value="${learner.id}"`);
    expect(invalidAmount.text).toContain('Payment amount must be greater than zero.');
  });

  it('rejects an inactive or unknown learner identifier without recording a payment', async () => {
    const accountant = await authenticateTestUser('accountant');
    const before = await authQueryOne('SELECT COUNT(*)::int AS count FROM payments');

    const invalidLearner = await accountant.post('/finance/payments/record').type('form').send({
      learner_id: '00000000-0000-0000-0000-000000000000',
      amount: '100',
      method: 'cash',
      payment_date: '2026-06-01',
      fee_section: 'tuition'
    });
    expect(invalidLearner.status).toBe(200);
    expect(invalidLearner.text).toContain('Select an active learner from the search suggestions.');

    const after = await authQueryOne('SELECT COUNT(*)::int AS count FROM payments');
    expect(after.count).toBe(before.count);
  });
});
