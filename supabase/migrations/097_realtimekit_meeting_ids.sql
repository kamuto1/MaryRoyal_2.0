UPDATE live_classrooms
SET status = 'ended',
    ended_at = COALESCE(ended_at, NOW())
WHERE status = 'live';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'live_classrooms'
      AND column_name = 'room_name'
  ) THEN
    ALTER TABLE live_classrooms RENAME COLUMN room_name TO provider_meeting_id;
  ELSIF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'live_classrooms'
      AND column_name = 'provider_meeting_id'
  ) THEN
    RAISE EXCEPTION 'live_classrooms must contain room_name or provider_meeting_id';
  END IF;
END
$$;
