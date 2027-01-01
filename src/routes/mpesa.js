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
const { normalizeFeeSections } = require('../lib/fee-sections');
const {
  MpesaConfigurationError,
  getMpesaConfig,
  initiateStkPush,
  isCallbackTokenValid,
  isMpesaConfigured,
  normalizeKenyanPhone,
  readStkCallback
} = require('../lib/mpesa-daraja');

const router = express.Router();
const FINANCE_ROLES = ['developer', 'director', 'head_teacher', 'accountant', 'secretary'];

function statementRedirect(res, learnerId, status) {
  const params = new URLSearchParams({ learner_id: learnerId, mpesa: status });
  return res.redirect(303, `/finance/my-statement?${params}`);
}

function parentWantsJson(req) {
  return String(req.get('accept') || '').includes('application/json');
}

router.get('/request/:id', requireAuth, requireRole('parent'), async (req, res, next) => {
  try {
    const request = await queryOne(
      `SELECT request.status, request.result_description, request.mpesa_receipt_number,
              receipt.receipt_no
       FROM mpesa_stk_requests request
       LEFT JOIN payments payment ON payment.id = request.payment_id
       LEFT JOIN receipts receipt ON receipt.payment_id = payment.id
       WHERE request.id = $1 AND request.parent_id = $2`,
      [req.params.id, req.session.user.id]
    );
    if (!request) return res.sendStatus(404);
    return res.json(request);
  } catch (error) { next(error); }
});

router.get('/prompt', requireAuth, requireRole(...FINANCE_ROLES), async (req, res, next) => {
  try {
    const learners = await query(
      `SELECT l.id, l.full_name, l.admission_no, c.name AS class_name,
              GREATEST(0, COALESCE((SELECT SUM(fs.amount) FROM fee_structures fs
                WHERE fs.class_id = l.class_id AND fs.year = $1), 0)
                - COALESCE((SELECT SUM(p.amount) FROM payments p
                  WHERE p.learner_id = l.id AND EXTRACT(YEAR FROM p.payment_date) = $1), 0)) AS balance
       FROM learners l LEFT JOIN classes c ON c.id = l.class_id
       WHERE l.status = 'active'
       ORDER BY l.full_name`,
      [getCurrentSchoolYear()]
    );
    return res.render('finance/mpesa-prompt.njk', {
      title: 'Send M-Pesa prompt',
      learners: learners.rows,
      mpesaConfigured: isMpesaConfigured()
    });
  } catch (error) { next(error); }
});

router.post('/staff-stk-push', requireAuth, requireRole(...FINANCE_ROLES), async (req, res) => {
  const startedAt = performance.now();
  let outcome = 'error';
  let requestId = null;
  const userId = req.session.user.id;
  try {
    const config = getMpesaConfig();
    const learnerId = String(req.body.learner_id || '');
    const amountText = String(req.body.amount || '');
    const feeSections = normalizeFeeSections(req.body.fee_sections || req.body.fee_section, { defaultToTuition: true });
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(learnerId)
        || !/^[0-9]+$/.test(amountText)
        || !feeSections) {
      outcome = 'invalid';
      return res.status(400).json({ error: 'Choose a learner, at least one fee section and a whole KES amount.' });
    }
    const feeSection = feeSections.map(section => section[0].toUpperCase() + section.slice(1)).join(', ');
    const amount = Number(amountText);
    if (!Number.isSafeInteger(amount) || amount < 1) {
      outcome = 'invalid';
      return res.status(400).json({ error: 'Enter a valid whole KES amount.' });
    }
    let phone;
    try { phone = normalizeKenyanPhone(req.body.phone); }
    catch (error) {
      if (!(error instanceof TypeError)) throw error;
      outcome = 'invalid';
      return res.status(400).json({ error: 'Enter a valid Kenyan M-Pesa phone number.' });
    }

    const learner = await queryOne(
      `SELECT l.id, l.full_name,
              COALESCE((SELECT SUM(fs.amount) FROM fee_structures fs
                WHERE fs.class_id = l.class_id AND fs.year = $2), 0) AS total_fee,
              COALESCE((SELECT SUM(p.amount) FROM payments p
                WHERE p.learner_id = l.id AND EXTRACT(YEAR FROM p.payment_date) = $2), 0) AS total_paid
       FROM learners l WHERE l.id = $1 AND l.status = 'active'`,
      [learnerId, getCurrentSchoolYear()]
    );
    if (!learner) return res.status(404).json({ error: 'Active learner not found.' });
    const balance = Math.max(0, Number(learner.total_fee) - Number(learner.total_paid));
    if (amount > Math.floor(balance)) {
      outcome = 'invalid';
      return res.status(400).json({ error: 'The amount is higher than the learner’s outstanding balance.' });
    }

    requestId = crypto.randomUUID();
    const accountReference = `MRS${requestId.replace(/-/g, '').slice(0, 9).toUpperCase()}`;
    const created = await transaction(async client => {
      const active = await client.query(
        `SELECT id FROM mpesa_stk_requests WHERE initiated_by = $1 AND learner_id = $2
          AND status IN ('initiating', 'pending', 'review') LIMIT 1 FOR UPDATE`,
        [userId, learnerId]
      );
      if (active.rows[0]) return false;
      await client.query(
        `INSERT INTO mpesa_stk_requests
          (id, parent_id, initiated_by, learner_id, amount, phone, fee_section, account_reference, status)
         VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, 'initiating')`,
        [requestId, userId, learnerId, amount, phone, feeSection, accountReference]
      );
      return true;
    });
    if (!created) {
      outcome = 'pending';
      return res.status(409).json({ error: 'An M-Pesa request is already waiting for this learner.' });
    }

    const push = await initiateStkPush(config, { phone, amount, accountReference });
    await query(
      `UPDATE mpesa_stk_requests SET merchant_request_id = $1, checkout_request_id = $2,
        status = 'pending', result_description = $3, updated_at = NOW()
       WHERE id = $4 AND initiated_by = $5 AND status = 'initiating'`,
      [push.merchantRequestId, push.checkoutRequestId, push.customerMessage, requestId, userId]
    );
    outcome = 'accepted';
    return res.status(202).json({ requestId, status: 'pending', message: 'Prompt sent. Waiting for the parent to approve it on their phone.' });
  } catch (error) {
    if (error instanceof MpesaConfigurationError) {
      outcome = 'configuration';
      return res.status(503).json({ error: 'M-Pesa sandbox is not configured for this school.' });
    }
    if (requestId) {
      try {
        await query(`UPDATE mpesa_stk_requests SET status='failed', result_description='Unable to start M-Pesa request.', updated_at=NOW() WHERE id=$1 AND initiated_by=$2 AND status='initiating'`, [requestId, userId]);
      } catch { console.error('Unable to persist failed staff M-Pesa request status.'); }
    }
    const reference = `MPESA-STAFF-${Date.now().toString(36).toUpperCase()}`;
    console.error(reference, error instanceof Error ? error.message : 'Unexpected staff STK Push error.');
    return res.status(502).json({ error: 'M-Pesa did not accept the prompt. Check the phone number and try again.' });
  } finally {
    metric('mpesa.staff_stk_push.requests', 1, { outcome });
    metric('mpesa.staff_stk_push.duration_ms', performance.now() - startedAt, { outcome });
  }
});

router.get('/staff-request/:id', requireAuth, requireRole(...FINANCE_ROLES), async (req, res, next) => {
  try {
    const request = await queryOne(
      `SELECT request.status, request.result_description, request.mpesa_receipt_number, receipt.receipt_no
       FROM mpesa_stk_requests request LEFT JOIN receipts receipt ON receipt.payment_id=request.payment_id
       WHERE request.id = $1 AND request.initiated_by = $2`,
      [req.params.id, req.session.user.id]
    );
    if (!request) return res.sendStatus(404);
    return res.json(request);
  } catch (error) { next(error); }
});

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
      if (parentWantsJson(req)) return res.status(400).json({ error: 'Enter a valid Kenyan M-Pesa phone number.' });
      return statementRedirect(res, learnerId, 'invalid');
    }
    const amountText = typeof req.body.amount === 'string' ? req.body.amount : '';
    const amount = Number(amountText);
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(learnerId)
        || !/^[0-9]+$/.test(amountText)
        || !Number.isSafeInteger(amount)
        || amount < 1) {
      outcome = 'invalid';
      if (parentWantsJson(req)) return res.status(400).json({ error: 'Enter a valid payment amount.' });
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
      if (parentWantsJson(req)) return res.status(403).json({ error: 'This learner is not linked to your parent account.' });
      return res.sendStatus(403);
    }

    const balance = Math.max(0, Number(learner.total_fee) - Number(learner.total_paid));
    if (amount > balance) {
      outcome = 'invalid';
      if (parentWantsJson(req)) return res.status(400).json({ error: 'The amount is greater than the learner’s outstanding balance.' });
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
      if (active.rows[0]) return { pending: true, id: active.rows[0].id };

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
      if (parentWantsJson(req)) return res.status(202).json({ requestId: created.id, message: 'An M-Pesa prompt is already waiting. Complete it on your phone.' });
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
    if (parentWantsJson(req)) {
      return res.status(202).json({ requestId, message: 'Prompt sent. Approve the request on your phone.' });
    }
    return statementRedirect(res, learnerId, 'sent');
  } catch (error) {
    if (error instanceof MpesaConfigurationError) {
      outcome = 'configuration';
      if (parentWantsJson(req)) return res.status(503).json({ error: 'M-Pesa is not configured for this school yet.' });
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
    if (parentWantsJson(req)) return res.status(502).json({ error: 'M-Pesa did not accept the prompt. Check the phone number and try again.' });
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
        `SELECT id, parent_id, initiated_by, learner_id, amount, phone, fee_section, merchant_request_id, status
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
         VALUES ($1, $2, 'mpesa', $3, (NOW() AT TIME ZONE 'Africa/Nairobi')::date, $4, $5)
         RETURNING id`,
        [request.learner_id, request.amount, callback.receiptNumber, request.initiated_by, request.fee_section || 'tuition']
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
