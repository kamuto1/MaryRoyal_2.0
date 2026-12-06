UPDATE live_classrooms
SET status = 'ended',
    ended_at = COALESCE(ended_at, NOW())
WHERE status = 'live';

ALTER TABLE live_classrooms
  RENAME COLUMN room_name TO provider_meeting_id;
