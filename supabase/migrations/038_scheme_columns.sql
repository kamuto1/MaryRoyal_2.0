-- DEC-056: store the school's ten-column scheme entry on the existing week table.
ALTER TABLE scheme_weeks ADD COLUMN IF NOT EXISTS columns_json JSONB;
ALTER TABLE curriculum_sources ADD COLUMN IF NOT EXISTS scheme_generated_at TIMESTAMPTZ;
