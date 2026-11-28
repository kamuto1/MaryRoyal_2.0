const { query, queryAll, queryOne, authQuery } = require('../db/connection');

/**
 * Persist an outcome notification for a user and flag the related menu section
 * @param {string} userId - Target user UUID
 * @param {string} section - Navigation section (e.g. 'leave', 'welfare', 'schemes', 'lesson-plans', 'diary', 'curriculum')
 * @param {string} message - Explicit notification message
 */
async function createNotification(userId, section, message) {
  if (!userId || !section || !message) return null;
  const res = await query(
    `INSERT INTO user_notifications (user_id, section, message, is_read, created_at)
     VALUES ($1, $2, $3, FALSE, NOW()) RETURNING id`,
    [userId, section.toLowerCase(), message.trim()]
  );
  return res.rows[0]?.id;
}

/** Notify several users at once (deduplicated, empty ids ignored). */
async function notifyUsers(userIds, section, message) {
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (!ids.length || !section || !message) return 0;
  const result = await query(
    `INSERT INTO user_notifications (user_id, section, message, is_read, created_at)
     SELECT recipient, $2, $3, FALSE, NOW()
     FROM unnest($1::uuid[]) AS recipient
     RETURNING id`,
    [ids, section.toLowerCase(), message.trim()]
  );
  return result.rowCount;
}

/** Notify every active user holding one of the given roles. */
async function notifyRoles(roles, section, message, excludeUserId = null) {
  if (!roles || !roles.length || !section || !message) return 0;
  const inserted = await authQuery(
    `INSERT INTO user_notifications (user_id, section, message, is_read, created_at)
     SELECT id, $2, $3, FALSE, NOW()
     FROM profiles
     WHERE role = ANY($1::text[]) AND status = 'active'
       AND ($4::uuid IS NULL OR id <> $4::uuid)
     RETURNING id`,
    [roles, section.toLowerCase(), message.trim(), excludeUserId]
  );
  return inserted.rowCount;
}

/** Retrieve active unread sections for a user. */
async function getUnreadSections(userId) {
  if (!userId) return [];
  const rows = await queryAll(
    `SELECT DISTINCT section FROM user_notifications WHERE user_id = $1 AND is_read = FALSE`,
    [userId]
  );
  return rows.map(r => r.section);
}

/** Unread counts per section, used for the red number badge in navigation. */
async function getUnreadCounts(userId) {
  if (!userId) return {};
  const rows = await queryAll(
    `SELECT section, COUNT(*)::int AS count FROM user_notifications
     WHERE user_id = $1 AND is_read = FALSE GROUP BY section`,
    [userId]
  );
  const counts = {};
  rows.forEach(r => { counts[r.section] = r.count; });
  return counts;
}

/** Read the user shell's notification and privilege state in one DB round trip. */
async function getUserShellState(userId) {
  if (!userId) return { unreadSections: [], notificationCounts: {}, privileges: [] };
  const row = await queryOne(
    `SELECT
       COALESCE((
         SELECT array_agg(section ORDER BY section)
         FROM (SELECT DISTINCT section FROM user_notifications
               WHERE user_id = $1 AND is_read = FALSE) unread
       ), ARRAY[]::text[]) AS unread_sections,
       COALESCE((
         SELECT jsonb_object_agg(section, count)
         FROM (SELECT section, COUNT(*)::int AS count
               FROM user_notifications
               WHERE user_id = $1 AND is_read = FALSE
               GROUP BY section) counts
       ), '{}'::jsonb) AS notification_counts,
       COALESCE((
         SELECT jsonb_build_object('created_at', created_at, 'id', id)
         FROM user_notifications
         WHERE user_id = $1
         ORDER BY created_at DESC, id DESC
         LIMIT 1
       ), jsonb_build_object('created_at', clock_timestamp(), 'id', '00000000-0000-0000-0000-000000000000')) AS notification_cursor,
       COALESCE((
         SELECT array_agg(privilege ORDER BY privilege)
         FROM user_privileges
         WHERE user_id = $1 AND revoked_at IS NULL
       ), ARRAY[]::text[]) AS privileges`,
    [userId]
  );
  return {
    unreadSections: row?.unread_sections || [],
    notificationCounts: row?.notification_counts || {},
    notificationCursor: row?.notification_cursor || null,
    privileges: row?.privileges || []
  };
}

/** Mark all notifications in a section as read for a user. */
async function markSectionRead(userId, section) {
  if (!userId || !section) return;
  await query(
    `UPDATE user_notifications SET is_read = TRUE WHERE user_id = $1 AND section = $2 AND is_read = FALSE`,
    [userId, section.toLowerCase()]
  );
}

module.exports = {
  createNotification,
  notifyUsers,
  notifyRoles,
  getUnreadSections,
  getUnreadCounts,
  getUserShellState,
  markSectionRead
};
