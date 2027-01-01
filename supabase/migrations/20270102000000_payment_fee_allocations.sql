-- Store the amount applied to each selected fee section on a payment.
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS fee_allocations JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN payments.fee_allocations IS
  'Per-section allocation for this payment, e.g. {"tuition": 3000, "food": 2000}.';
