CREATE TABLE IF NOT EXISTS mpesa_stk_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id UUID NOT NULL REFERENCES profiles(id),
  learner_id UUID NOT NULL REFERENCES learners(id),
  amount NUMERIC NOT NULL CHECK (amount > 0 AND amount = TRUNC(amount)),
  phone TEXT NOT NULL CHECK (phone ~ '^254[17][0-9]{8}$'),
  account_reference TEXT NOT NULL UNIQUE,
  merchant_request_id TEXT,
  checkout_request_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'initiating'
    CHECK (status IN ('initiating', 'pending', 'paid', 'failed', 'review')),
  result_code INTEGER,
  result_description TEXT,
  mpesa_receipt_number TEXT UNIQUE,
  payment_id UUID UNIQUE REFERENCES payments(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mpesa_stk_requests_parent_learner
  ON mpesa_stk_requests (parent_id, learner_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mpesa_stk_requests_one_active_per_learner
  ON mpesa_stk_requests (parent_id, learner_id)
  WHERE status IN ('initiating', 'pending', 'review');

ALTER TABLE mpesa_stk_requests ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON mpesa_stk_requests TO mrs_app;

DROP POLICY IF EXISTS mpesa_stk_requests_read ON mpesa_stk_requests;
CREATE POLICY mpesa_stk_requests_read ON mpesa_stk_requests
  FOR SELECT TO mrs_app
  USING (
    parent_id = app_user_id()
    OR app_user_role() IN ('developer', 'director', 'head_teacher', 'accountant', 'secretary', 'mpesa_webhook')
  );
DROP POLICY IF EXISTS mpesa_stk_requests_insert ON mpesa_stk_requests;
CREATE POLICY mpesa_stk_requests_insert ON mpesa_stk_requests
  FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() = 'parent'
    AND parent_id = app_user_id()
    AND app_is_parent_of_learner(learner_id)
  );
DROP POLICY IF EXISTS mpesa_stk_requests_parent_update ON mpesa_stk_requests;
CREATE POLICY mpesa_stk_requests_parent_update ON mpesa_stk_requests
  FOR UPDATE TO mrs_app
  USING (app_user_role() = 'parent' AND parent_id = app_user_id())
  WITH CHECK (app_user_role() = 'parent' AND parent_id = app_user_id());
DROP POLICY IF EXISTS mpesa_stk_requests_webhook_update ON mpesa_stk_requests;
CREATE POLICY mpesa_stk_requests_webhook_update ON mpesa_stk_requests
  FOR UPDATE TO mrs_app
  USING (app_user_role() = 'mpesa_webhook')
  WITH CHECK (app_user_role() = 'mpesa_webhook');

DROP POLICY IF EXISTS mpesa_webhook_payments_read ON payments;
CREATE POLICY mpesa_webhook_payments_read ON payments
  FOR SELECT TO mrs_app
  USING (app_user_role() = 'mpesa_webhook');
DROP POLICY IF EXISTS mpesa_webhook_payments_insert ON payments;
CREATE POLICY mpesa_webhook_payments_insert ON payments
  FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() = 'mpesa_webhook'
    AND method = 'mpesa'
    AND EXISTS (
      SELECT 1 FROM mpesa_stk_requests request
      WHERE request.status IN ('initiating', 'pending')
        AND request.learner_id = payments.learner_id
        AND request.amount = payments.amount
        AND request.mpesa_receipt_number = payments.reference
    )
  );
DROP POLICY IF EXISTS mpesa_webhook_receipts_read ON receipts;
CREATE POLICY mpesa_webhook_receipts_read ON receipts
  FOR SELECT TO mrs_app
  USING (app_user_role() = 'mpesa_webhook');
DROP POLICY IF EXISTS mpesa_webhook_receipts_insert ON receipts;
CREATE POLICY mpesa_webhook_receipts_insert ON receipts
  FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() = 'mpesa_webhook'
    AND EXISTS (
      SELECT 1
      FROM payments payment
      JOIN mpesa_stk_requests request
        ON request.learner_id = payment.learner_id
       AND request.amount = payment.amount
       AND request.mpesa_receipt_number = payment.reference
      WHERE payment.id = receipts.payment_id
        AND payment.method = 'mpesa'
        AND request.status IN ('initiating', 'pending')
    )
  );
