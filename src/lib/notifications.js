const { query, queryAll, authQuery } = require('../db/connection');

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
  for (const id of ids) await createNotification(id, section, message);
  return ids.length;
}

/** Notify every active user holding one of the given roles. */
async function notifyRoles(roles, section, message, excludeUserId = null) {
  if (!roles || !roles.length) return 0;
  const users = await authQuery(
    `SELECT id FROM profiles WHERE role = ANY($1::text[]) AND status = 'active'`,
    [roles]
  );
  return notifyUsers(users.rows.map(u => u.id).filter(id => id !== excludeUserId), section, message);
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
  markSectionRead
};
