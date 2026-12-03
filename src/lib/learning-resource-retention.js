'use strict';

const { pool } = require('../db/connection');
const fileStorage = require('./file-storage');

async function purgeExpiredAssignmentImages(limit = 100) {
  const { rows } = await pool.query(
    `SELECT id, storage_path FROM learning_files
     WHERE file_role = 'assignment_resource'
       AND content_type IN ('image/jpeg', 'image/png', 'image/webp')
       AND expires_at IS NOT NULL AND expires_at <= NOW()
     ORDER BY expires_at, id LIMIT $1`,
    [Math.max(1, Math.min(Number(limit) || 100, 500))]
  );
  let purged = 0;
  let failed = 0;
  for (const row of rows) {
    const key = fileStorage.keyFromUploadPath(row.storage_path);
    if (!key || !key.startsWith('uploads/learning/')) {
      failed += 1;
      console.error('Learning resource retention skipped an invalid storage path', row.id);
      continue;
    }
    try {
      // Use the Storage API so the object and its database metadata stay in sync.
      await fileStorage.remove(key);
      const result = await pool.query(
        `DELETE FROM learning_files WHERE id = $1 AND expires_at <= NOW()`, [row.id]
      );
      purged += result.rowCount;
    } catch (error) {
      failed += 1;
      console.error('Learning image retention failed', row.id, error);
    }
  }

  // Remove uploads abandoned before the teacher saved the assignment. Keep
  // any object now referenced by learning_files regardless of its age.
  let pendingChecked = 0;
  const pendingFiles = await fileStorage.list('uploads/learning/resources', 1000);
  for (const item of pendingFiles) {
    if (!item.name || !item.created_at || Date.now() - new Date(item.created_at).getTime() < 24 * 60 * 60 * 1000) continue;
    const path = `uploads/learning/resources/${item.name}`;
    const referenced = await pool.query('SELECT EXISTS (SELECT 1 FROM learning_files WHERE storage_path = $1) AS found', [path]);
    if (referenced.rows[0]?.found) continue;
    pendingChecked += 1;
    try { await fileStorage.remove(path); purged += 1; }
    catch (error) { failed += 1; console.error('Abandoned learning upload cleanup failed', path, error); }
  }
  return { checked: rows.length, pendingChecked, purged, failed };
}

module.exports = { purgeExpiredAssignmentImages };
