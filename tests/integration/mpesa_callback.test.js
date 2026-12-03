import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import request from 'supertest';
import app from '../../src/server.js';
import { authQuery, authQueryOne } from '../../src/db/connection.js';

describe('M-Pesa callback reconciliation', () => {
  let parentId;
  let learnerId;
  let requestId;
  let checkoutRequestId;
  let receiptNumber;
  let callbackToken;
  let previousCallbackToken;

  beforeAll(async () => {
    const linked = await authQueryOne(
      `SELECT p.id AS parent_id, l.id AS learner_id
       FROM profiles p
       JOIN guardians g ON g.user_id = p.id
       JOIN learner_guardians lg ON lg.guardian_id = g.id
       JOIN learners l ON l.id = lg.learner_id
       WHERE p.role = 'parent' AND l.status = 'active'
       LIMIT 1`
    );
    if (!linked) throw new Error('The local database needs a linked parent and learner for this test.');
    parentId = linked.parent_id;
    learnerId = linked.learner_id;
    requestId = crypto.randomUUID();
    checkoutRequestId = `checkout-${requestId}`;
    receiptNumber = `TST${requestId.replace(/-/g, '').slice(0, 7).toUpperCase()}`;
    previousCallbackToken = process.env.MPESA_CALLBACK_TOKEN;
    callbackToken = crypto.randomBytes(32).toString('hex');
    process.env.MPESA_CALLBACK_TOKEN = callbackToken;

    await authQuery(
      `INSERT INTO mpesa_stk_requests
        (id, parent_id, learner_id, amount, phone, account_reference,
         merchant_request_id, checkout_request_id, status)
       VALUES ($1, $2, $3, 1, '254712345678', $4, 'merchant-test', $5, 'pending')`,
      [requestId, parentId, learnerId, `MRS${requestId.replace(/-/g, '').slice(0, 9).toUpperCase()}`, checkoutRequestId]
    );
  });

  afterAll(async () => {
    if (requestId) {
      await authQuery(`DELETE FROM receipts WHERE payment_id IN (
        SELECT payment_id FROM mpesa_stk_requests WHERE id = $1 AND payment_id IS NOT NULL
      )`, [requestId]);
      await authQuery(`UPDATE mpesa_stk_requests SET payment_id = NULL WHERE id = $1`, [requestId]);
      await authQuery(`DELETE FROM payments WHERE reference = $1`, [receiptNumber]);
      await authQuery(`DELETE FROM mpesa_stk_requests WHERE id = $1`, [requestId]);
    }
    if (previousCallbackToken === undefined) delete process.env.MPESA_CALLBACK_TOKEN;
    else process.env.MPESA_CALLBACK_TOKEN = previousCallbackToken;
  });

  it('records a confirmed payment once and safely ignores a duplicate callback', async () => {
    const payload = {
      Body: {
        stkCallback: {
          MerchantRequestID: 'merchant-test',
          CheckoutRequestID: checkoutRequestId,
          ResultCode: 0,
          ResultDesc: 'The service request is processed successfully.',
          CallbackMetadata: {
            Item: [
              { Name: 'Amount', Value: 1 },
              { Name: 'MpesaReceiptNumber', Value: receiptNumber },
              { Name: 'PhoneNumber', Value: 254712345678 }
            ]
          }
        }
      }
    };

    const callbackUrl = `/finance/mpesa/callback/${callbackToken}`;
    const first = await request(app).post(callbackUrl).send(payload);
    expect(first.status).toBe(200);
    expect(first.body.ResultCode).toBe(0);

    const paymentRequest = await authQueryOne(
      `SELECT status, payment_id, mpesa_receipt_number
       FROM mpesa_stk_requests WHERE id = $1`,
      [requestId]
    );
    expect(paymentRequest.status).toBe('paid');
    expect(paymentRequest.mpesa_receipt_number).toBe(receiptNumber);
    expect(paymentRequest.payment_id).toBeTruthy();

    const payment = await authQueryOne(
      `SELECT method, reference, amount FROM payments WHERE id = $1`,
      [paymentRequest.payment_id]
    );
    expect(payment).toMatchObject({ method: 'mpesa', reference: receiptNumber, amount: '1' });
    expect(await authQueryOne(
      `SELECT receipt_no FROM receipts WHERE payment_id = $1`,
      [paymentRequest.payment_id]
    )).toMatchObject({ receipt_no: expect.stringMatching(/^REC-\d{4}-\d{4}$/) });

    const duplicate = await request(app).post(callbackUrl).send(payload);
    expect(duplicate.status).toBe(200);
    expect(await authQueryOne(
      `SELECT COUNT(*)::int AS count FROM payments WHERE reference = $1`,
      [receiptNumber]
    )).toMatchObject({ count: 1 });
  });
});
