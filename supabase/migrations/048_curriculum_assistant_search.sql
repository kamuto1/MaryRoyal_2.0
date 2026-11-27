-- The deterministic Curriculum Assistant retrieves source excerpts through
-- the existing grade/subject Row Level Security policy. Read only is needed.
GRANT SELECT ON curriculum_chunks TO mrs_app;

-- Keep provenance attached from every accepted item to its immutable source.
ALTER TABLE curriculum_items
  ADD COLUMN IF NOT EXISTS source_id UUID REFERENCES curriculum_sources(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_curriculum_items_source ON curriculum_items(source_id);

UPDATE curriculum_items ci
SET source_id = (
  SELECT cc.source_id
  FROM curriculum_candidates cc
  WHERE cc.status = 'accepted'
    AND cc.proposed_text = ci.item_text
    AND cc.source_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM curriculum_sources cs
      WHERE cs.id = cc.source_id AND cs.grade = ci.grade AND LOWER(cs.subject) = LOWER(ci.subject)
    )
  ORDER BY cc.reviewed_at DESC NULLS LAST, cc.created_at DESC
  LIMIT 1
)
WHERE ci.source_id IS NULL;
