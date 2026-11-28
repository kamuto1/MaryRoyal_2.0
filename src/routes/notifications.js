'use strict';

const express = require('express');
const router = express.Router();
const { queryOne } = require('../db/connection');
const { requireAuth } = require('../middleware/auth');

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const BATCH_SIZE = 25;
const SECTION_PATHS = {
  attendance: '/attendance',
  complaints: '/complaints',
  curriculum: '/curriculum/assistant',
  diary: '/diary',
  exams: '/exams',
  feedback: '/feedback',
  leave: '/leave',
  'lesson-plans': '/lesson-plans',
  messages: '/messages',
  schemes: '/schemes',
  welfare: '/welfare/member'
};

router.get('/poll', requireAuth, async (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0'
  });

  const sinceAt = String(req.query.since || '');
  const sinceId = String(req.query.id || ZERO_UUID);
  const cursorDate = new Date(sinceAt);
  if (!sinceAt || Number.isNaN(cursorDate.getTime())
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sinceId)) {
    return res.status(400).json({ error: 'Invalid notification cursor.' });
  }

  try {
    const snapshot = await queryOne(
      `WITH fresh AS (
         SELECT id, section, message, created_at
         FROM user_notifications
         WHERE user_id = $1 AND (created_at, id) > ($2::timestamptz, $3::uuid)
         ORDER BY created_at, id
         LIMIT ${BATCH_SIZE}
       ), counts AS (
         SELECT section, COUNT(*)::int AS count
         FROM user_notifications
         WHERE user_id = $1 AND is_read = FALSE
         GROUP BY section
       )
       SELECT
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
           'id', id, 'section', section, 'message', message, 'created_at', created_at
         ) ORDER BY created_at, id) FROM fresh), '[]'::jsonb) AS notifications,
         COALESCE((SELECT jsonb_object_agg(section, count) FROM counts), '{}'::jsonb) AS notification_counts,
         (SELECT COUNT(*)::int FROM fresh) AS notification_count,
         (SELECT created_at FROM fresh ORDER BY created_at DESC, id DESC LIMIT 1) AS last_created_at,
         (SELECT id FROM fresh ORDER BY created_at DESC, id DESC LIMIT 1) AS last_id,
         clock_timestamp() AS observed_at`,
      [req.session.user.id, cursorDate.toISOString(), sinceId]
    );

    const notifications = (snapshot?.notifications || []).map(item => ({
      ...item,
      message: String(item.message || '').replace(/\bGrade 0\b/g, 'PG / PP1 / PP2 (EYE)'),
      href: item.section === 'support'
        ? (req.session.user.role === 'developer' ? '/dev/support' : '/support')
        : item.section === 'curriculum'
          ? (['developer', 'head_teacher', 'deputy', 'senior_teacher'].includes(req.session.user.role)
            ? '/curriculum?status=pending' : '/curriculum/assistant')
        : (SECTION_PATHS[item.section] || null)
    }));
    const hasMore = Number(snapshot?.notification_count || 0) === BATCH_SIZE;
    res.json({
      notifications,
      counts: snapshot?.notification_counts || {},
      cursor: hasMore && snapshot.last_created_at && snapshot.last_id
        ? { created_at: snapshot.last_created_at, id: snapshot.last_id }
        : { created_at: snapshot?.observed_at || new Date(), id: ZERO_UUID },
      hasMore
    });
  } catch (error) {
    console.error('Live notification poll failed:', error.message);
    res.status(503).json({ error: 'Notifications are temporarily unavailable.' });
  }
});

module.exports = router;
