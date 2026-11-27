-- DEC-054: record which fee section a payment belongs to.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS fee_section TEXT;
