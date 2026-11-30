'use strict';

const { pool } = require('../db/connection');
const fileStorage = require('./file-storage');

async function purgeSupersededCurriculumCsvs(limit = 50) {
  const { rows } = await pool.query(
    `SELECT source.pdf_path AS file_path, MIN(source.file_purge_after) AS purge_after
     FROM curriculum_sources source
     WHERE source.source_type IN ('school_scheme', 'school_design')
       AND source.archived IS TRUE
       AND source.file_purge_after <= NOW()
       AND source.file_purged_at IS NULL
       AND source.pdf_path IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
         FROM curriculum_sources keeper
         WHERE keeper.pdf_path = source.pdf_path
           AND NOT (
             keeper.source_type IN ('school_scheme', 'school_design')
             AND keeper.archived IS TRUE
             AND keeper.file_purge_after <= NOW()
           )
       )
     GROUP BY source.pdf_path
     ORDER BY MIN(source.file_purge_after), source.pdf_path
     LIMIT $1`,
    [Math.max(1, Math.min(Number(limit) || 50, 100))]
  );

  let purged = 0;
  let failed = 0;
  for (const row of rows) {
    const key = fileStorage.keyFromUploadPath(row.file_path);
    if (!key || !key.startsWith('uploads/curriculum/')) {
      failed += 1;
      console.error('Curriculum CSV retention skipped an invalid stored path', row.file_path);
      continue;
    }
    try {
      await fileStorage.remove(key);
      const result = await pool.query(
        `UPDATE curriculum_sources
         SET file_purged_at = NOW(), updated_at = NOW()
        WHERE pdf_path = $1 AND source_type IN ('school_scheme', 'school_design')
           AND archived IS TRUE AND file_purge_after <= NOW()
           AND file_purged_at IS NULL`,
        [row.file_path]
      );
      purged += result.rowCount;
    } catch (error) {
      failed += 1;
      console.error('Curriculum CSV retention removal failed', row.file_path, error);
    }
  }
  return { checked: rows.length, purged, failed };
}

module.exports = { purgeSupersededCurriculumCsvs };
