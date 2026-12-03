'use strict';

const { query } = require('../db/connection');
const { getCurrentSchoolYear } = require('./school-year');

async function generateReceiptNumber(clientOrDb, targetYear) {
  const year = targetYear || getCurrentSchoolYear();
  const prefix = `REC-${year}-`;
  const runner = clientOrDb.query ? clientOrDb : { query };
  const result = await runner.query(
    `SELECT receipt_no FROM receipts WHERE receipt_no LIKE $1 ORDER BY receipt_no DESC LIMIT 1`,
    [`${prefix}%`]
  );

  let nextSeq = 1;
  if (result.rows && result.rows.length > 0) {
    const parts = result.rows[0].receipt_no.split('-');
    const lastNum = parseInt(parts[parts.length - 1], 10);
    if (!isNaN(lastNum)) nextSeq = lastNum + 1;
  } else {
    const countResult = await runner.query(`SELECT COUNT(*) AS count FROM receipts`);
    const count = parseInt(countResult.rows[0].count, 10);
    if (count > 0) nextSeq = count + 1;
  }

  return `${prefix}${String(nextSeq).padStart(4, '0')}`;
}

module.exports = { generateReceiptNumber };
