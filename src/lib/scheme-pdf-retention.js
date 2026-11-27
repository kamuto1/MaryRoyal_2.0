'use strict';

const { pool } = require('../db/connection');
const fileStorage = require('./file-storage');

async function purgeSupersededSchemePdfs(limit = 50) {
  const { rows } = await pool.query(
    `SELECT id, file_path
     FROM curriculum_scheme_documents
     WHERE superseded_at IS NOT NULL AND purge_after <= NOW() AND purged_at IS NULL
     ORDER BY purge_after, id
     LIMIT $1`,
    [Math.max(1, Math.min(Number(limit) || 50, 100))]
  );
  let purged = 0;
  let failed = 0;
  for (const row of rows) {
    const key = fileStorage.keyFromUploadPath(row.file_path);
    if (!key || !key.startsWith('uploads/scheme-work/')) {
      failed += 1;
      console.error('Scheme PDF retention skipped an invalid stored path', row.id);
      continue;
    }
    try {
      await fileStorage.remove(key);
      const result = await pool.query(
        `UPDATE curriculum_scheme_documents
         SET purged_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND superseded_at IS NOT NULL
           AND purge_after <= NOW() AND purged_at IS NULL`,
        [row.id]
      );
      purged += result.rowCount;
    } catch (error) {
      failed += 1;
      console.error('Scheme PDF retention removal failed', row.id, error);
    }
  }
  return { checked: rows.length, purged, failed };
}

module.exports = { purgeSupersededSchemePdfs };
