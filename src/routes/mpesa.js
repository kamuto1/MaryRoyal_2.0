'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { metric } = require('@vercel/functions');
const {
  query,
  queryOne,
  transaction,
  runWithSecurityContext
} = require('../db/connection');
const { requireAuth, requireRole } = require('../middleware/auth');
const { generateReceiptNumber } = require('../lib/receipt-number');
const { getCurrentSchoolYear } = require('../lib/school-year');
const {
  MpesaConfigurationError,
  getMpesaConfig,
  initiateStkPush,
  isCallbackTokenValid,
  normalizeKenyanPhone,
  readStkCallback
} = require('../lib/mpesa-daraja');

const router = express.Router();

function statementRedirect(res, learnerId, status) {
  const params = new URLSearchParams({ learner_id: learnerId, mpesa: status });
  return res.redirect(303, `/finance/my-statement?${params}`);
}

router.post('/stk-push', requireAuth, requireRole('parent'), async (req, res) => {
  const startedAt = performance.now();
  let outcome = 'error';
  let requestId = null;
  const learnerId = String(req.body.learner_id || '');

  try {
    const config = getMpesaConfig();
    let phone;
    try {
      phone = normalizeKenyanPhone(req.body.phone);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      outcome = 'invalid';
      return statementRedirect(res, learnerId, 'invalid');
    }
    const amountText = typeof req.body.amount === 'string' ? req.body.amount : '';
    const amount = Number(amountText);
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(learnerId)
        || !/^[0-9]+$/.test(amountText)
        || !Number.isSafeInteger(amount)
        || amount < 1) {
      outcome = 'invalid';
      return statementRedirect(res, learnerId, 'invalid');
    }

    const learner = await queryOne(
      `SELECT l.id, l.full_name,
              COALESCE((SELECT SUM(fs.amount) FROM fee_structures fs
                        WHERE fs.class_id = l.class_id AND fs.year = $2), 0) AS total_fee,
              COALESCE((SELECT SUM(p.amount) FROM payments p
                        WHERE p.learner_id = l.id AND EXTRACT(YEAR FROM p.payment_date) = $2), 0) AS total_paid
       FROM learners l
       WHERE l.id = $1 AND l.status = 'active'
         AND EXISTS (
           SELECT 1 FROM learner_guardians lg
           JOIN guardians g ON g.id = lg.guardian_id
           WHERE lg.learner_id = l.id AND g.user_id = $3
         )`,
      [learnerId, getCurrentSchoolYear(), req.session.user.id]
    );
    if (!learner) {
      outcome = 'unauthorized_learner';
      return res.sendStatus(403);
    }

    const balance = Math.max(0, Number(learner.total_fee) - Number(learner.total_paid));
    if (amount > balance) {
      outcome = 'invalid';
      return statementRedirect(res, learnerId, 'invalid');
    }

    requestId = crypto.randomUUID();
    const accountReference = `MRS${requestId.replace(/-/g, '').slice(0, 9).toUpperCase()}`;
    const created = await transaction(async client => {
      const active = await client.query(
        `SELECT id FROM mpesa_stk_requests
         WHERE parent_id = $1 AND learner_id = $2
           AND status IN ('initiating', 'pending', 'review')
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [req.session.user.id, learnerId]
      );
      if (active.rows[0]) return { pending: true };

      await client.query(
        `INSERT INTO mpesa_stk_requests
           (id, parent_id, learner_id, amount, phone, account_reference, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'initiating')`,
        [requestId, req.session.user.id, learnerId, amount, phone, accountReference]
      );
      return { pending: false };
    });
    if (created.pending) {
      outcome = 'pending';
      return statementRedirect(res, learnerId, 'pending');
    }

    const push = await initiateStkPush(config, { phone, amount, accountReference });
    const updatedRequest = await query(
      `UPDATE mpesa_stk_requests
       SET merchant_request_id = $1, checkout_request_id = $2,
           status = 'pending', result_description = $3, updated_at = NOW()
       WHERE id = $4 AND parent_id = $5 AND status = 'initiating'`,
      [push.merchantRequestId, push.checkoutRequestId, push.customerMessage, requestId, req.session.user.id]
    );
    if (updatedRequest.rowCount !== 1) {
      const currentRequest = await queryOne(
        `SELECT status FROM mpesa_stk_requests WHERE id = $1 AND parent_id = $2`,
        [requestId, req.session.user.id]
      );
      if (currentRequest?.status !== 'paid') throw new Error('Unable to persist M-Pesa request status.');
    }

    outcome = 'accepted';
    return statementRedirect(res, learnerId, 'sent');
  } catch (error) {
    if (error instanceof MpesaConfigurationError) {
      outcome = 'configuration';
      return statementRedirect(res, learnerId, 'setup');
    }
    if (requestId) {
      try {
        await query(
          `UPDATE mpesa_stk_requests
           SET status = 'failed', result_description = 'Unable to start M-Pesa request.', updated_at = NOW()
           WHERE id = $1 AND parent_id = $2 AND status = 'initiating'`,
          [requestId, req.session.user.id]
        );
      } catch {
        console.error('Unable to persist failed M-Pesa request status.');
      }
    }
    const reference = `MPESA-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    console.error(reference, error instanceof Error ? error.message : 'Unexpected STK Push error.');
    outcome = 'error';
    return statementRedirect(res, learnerId, 'error');
  } finally {
    metric('mpesa.stk_push.requests', 1, { outcome });
    metric('mpesa.stk_push.duration_ms', performance.now() - startedAt, { outcome });
  }
});

router.post('/callback/:callbackToken', async (req, res) => {
  const startedAt = performance.now();
  let outcome = 'ignored';
  try {
    const expectedToken = process.env.MPESA_CALLBACK_TOKEN || '';
    if (!isCallbackTokenValid(req.params.callbackToken, expectedToken)) {
      outcome = 'unauthorized';
      return res.sendStatus(404);
    }

    const callback = readStkCallback(req.body);
    if (!callback) {
      outcome = 'invalid';
      return res.status(400).json({ ResultCode: 1, ResultDesc: 'Invalid callback payload.' });
    }

    const result = await runWithSecurityContext({ role: 'mpesa_webhook' }, () => transaction(async client => {
      const result = await client.query(
        `SELECT id, parent_id, learner_id, amount, phone, merchant_request_id, status
         FROM mpesa_stk_requests
         WHERE checkout_request_id = $1
         FOR UPDATE`,
        [callback.checkoutRequestId]
      );
      const request = result.rows[0];
      if (!request) return 'ignored';
      if (!['initiating', 'pending'].includes(request.status)) return 'duplicate';

      if (callback.resultCode !== 0) {
        await client.query(
          `UPDATE mpesa_stk_requests
           SET status = 'failed', result_code = $1, result_description = $2, updated_at = NOW()
           WHERE id = $3`,
          [callback.resultCode, callback.resultDescription || 'Payment was not completed.', request.id]
        );
        return 'failed';
      }

      let callbackPhone = null;
      try {
        callbackPhone = callback.phone ? normalizeKenyanPhone(callback.phone) : null;
      } catch {
        callbackPhone = null;
      }
      if (Number(callback.amount) !== Number(request.amount)
          || callbackPhone !== request.phone
          || !callback.receiptNumber
          || (request.merchant_request_id
            && callback.merchantRequestId !== request.merchant_request_id)) {
        await client.query(
          `UPDATE mpesa_stk_requests
           SET status = 'review', result_code = $1,
               result_description = 'Payment details need manual verification.', updated_at = NOW()
           WHERE id = $2`,
          [callback.resultCode, request.id]
        );
        return 'review';
      }

      const duplicateReceipt = await client.query(
        `SELECT id FROM mpesa_stk_requests
         WHERE mpesa_receipt_number = $1 AND id <> $2`,
        [callback.receiptNumber, request.id]
      );
      if (duplicateReceipt.rows.length) {
        await client.query(
          `UPDATE mpesa_stk_requests
           SET status = 'review', result_code = $1,
               result_description = 'M-Pesa receipt is already recorded.', updated_at = NOW()
           WHERE id = $2`,
          [callback.resultCode, request.id]
        );
        return 'review';
      }

      await client.query(
        `UPDATE mpesa_stk_requests
         SET mpesa_receipt_number = $1, result_code = $2,
             result_description = $3, updated_at = NOW()
         WHERE id = $4`,
        [callback.receiptNumber, callback.resultCode, callback.resultDescription || 'Payment confirmed.', request.id]
      );
      const payment = await client.query(
        `INSERT INTO payments (learner_id, amount, method, reference, payment_date, received_by, fee_section)
         VALUES ($1, $2, 'mpesa', $3, (NOW() AT TIME ZONE 'Africa/Nairobi')::date, NULL, NULL)
         RETURNING id`,
        [request.learner_id, request.amount, callback.receiptNumber]
      );

      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['mrs.receipt-number']);
      const receiptNo = await generateReceiptNumber(client, getCurrentSchoolYear());
      await client.query(
        `INSERT INTO receipts (receipt_no, payment_id, issued_by) VALUES ($1, $2, NULL)`,
        [receiptNo, payment.rows[0].id]
      );
      await client.query(
        `UPDATE mpesa_stk_requests
         SET status = 'paid', payment_id = $1, updated_at = NOW()
         WHERE id = $2`,
        [payment.rows[0].id, request.id]
      );
      return 'paid';
    }));

    outcome = result;
    return res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted.' });
  } catch (error) {
    const reference = `MPESA-CB-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    console.error(reference, error instanceof Error ? error.message : 'Unexpected callback error.');
    outcome = 'error';
    return res.status(500).json({ ResultCode: 1, ResultDesc: 'Callback processing failed.' });
  } finally {
    metric('mpesa.callback.processed', 1, { outcome });
    metric('mpesa.callback.duration_ms', performance.now() - startedAt, { outcome });
  }
});

module.exports = router;
