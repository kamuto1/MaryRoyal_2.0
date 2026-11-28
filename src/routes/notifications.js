'use strict';

const express = require('express');
const router = express.Router();
const { queryOne } = require('../db/connection');
const { requireAuth } = require('../middleware/auth');

router.get('/poll', requireAuth, async (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0'
  });

  try {
    const snapshot = await queryOne(
      `WITH counts AS (
         SELECT section, COUNT(*)::int AS count
         FROM user_notifications
         WHERE user_id = $1 AND is_read = FALSE
         GROUP BY section
       )
       SELECT
         COALESCE((SELECT jsonb_object_agg(section, count) FROM counts), '{}'::jsonb) AS notification_counts,
         clock_timestamp() AS observed_at`,
      [req.session.user.id]
    );

    const counts = snapshot?.notification_counts || {};
    res.json({
      counts,
      observedAt: snapshot?.observed_at || new Date()
    });
  } catch (error) {
    console.error('Live notification poll failed:', error.message);
    res.status(503).json({ error: 'Notifications are temporarily unavailable.' });
  }
});

module.exports = router;
