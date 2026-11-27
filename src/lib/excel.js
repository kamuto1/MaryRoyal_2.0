// Excel import and export helpers for marks and templates
const ExcelJS = require('exceljs');
const { Readable } = require('node:stream');

/**
 * Generate marks template Excel buffer for a specific class and subject
 * @param {string} classId
 * @param {string} subjectId
 * @param {Array<{ admission_no: string, full_name: string }>} learners
 * @returns {Buffer}
 */
async function generateMarksTemplate(classId, subjectId, learners = []) {
  const rows = (learners || []).map((l, index) => ({
    '#': index + 1,
    'Admission No': l.admission_no,
    'Learner Name': l.full_name,
    'Score': '',
    'Remarks': ''
  }));

  // If no learners, supply empty sample rows
  if (rows.length === 0) {
    rows.push({
      '#': 1,
      'Admission No': 'MRS-001',
      'Learner Name': 'Sample Learner',
      'Score': '',
      'Remarks': ''
    });
  }

  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Marks');
  worksheet.columns = [
    { header: '#', key: '#', width: 6 },
    { header: 'Admission No', key: 'Admission No', width: 18 },
    { header: 'Learner Name', key: 'Learner Name', width: 30 },
    { header: 'Score', key: 'Score', width: 12 },
    { header: 'Remarks', key: 'Remarks', width: 30 }
  ];
  worksheet.addRows(rows);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/**
 * Validate a single row from the imported Excel sheet
 * @param {Object} row Raw row object from excel
 * @param {Array|Map} learners Array or Map of valid learners in the target class
 * @param {number} maxMarks Maximum marks allowed for the exam (default 100)
 * @param {Set<string>} seenAdmissions Set of admission numbers already processed in this batch
 * @returns {Object} { valid, errors, learner_id, admission_no, learner_name, score, remarks }
 */
function validateImportRow(row, learners = [], maxMarks = 100, seenAdmissions = new Set()) {
  const errors = [];
  
  // Find admission number across possible column name variations
  const admKey = Object.keys(row).find(k => 
    /adm(ission)?[\s_-]*no/i.test(k) || /^admission$/i.test(k) || /^adm$/i.test(k)
  );
  const admission_no = admKey && row[admKey] ? String(row[admKey]).trim() : '';

  // Find score across possible column name variations
  const scoreKey = Object.keys(row).find(k => 
    /score/i.test(k) || /mark/i.test(k) || /points/i.test(k)
  );
  const rawScore = scoreKey !== undefined && row[scoreKey] !== undefined ? row[scoreKey] : '';

  // Find learner name
  const nameKey = Object.keys(row).find(k => 
    /name/i.test(k) || /learner/i.test(k) || /student/i.test(k)
  );
  const learner_name = nameKey && row[nameKey] ? String(row[nameKey]).trim() : '';

  // Find remarks
  const remarkKey = Object.keys(row).find(k => /remark/i.test(k) || /comment/i.test(k));
  const remarks = remarkKey && row[remarkKey] ? String(row[remarkKey]).trim() : '';

  // Validation 1: Admission number must be provided
  if (!admission_no) {
    errors.push('Missing Admission Number.');
  }

  // Validation 2: Duplicate check within the uploaded batch
  if (admission_no) {
    if (seenAdmissions.has(admission_no.toLowerCase())) {
      errors.push(`Duplicate admission number ${admission_no} in upload.`);
    } else {
      seenAdmissions.add(admission_no.toLowerCase());
    }
  }

  // Validation 3: Match learner in the class
  let matchedLearner = null;
  if (admission_no) {
    matchedLearner = Array.isArray(learners)
      ? learners.find(l => l.admission_no && l.admission_no.toLowerCase() === admission_no.toLowerCase())
      : (learners[admission_no.toLowerCase()] || null);

    if (!matchedLearner) {
      errors.push(`Learner with admission number "${admission_no}" was not found in this class.`);
    }
  }

  // Validation 4: Score must be valid number between 0 and maxMarks
  let score = null;
  if (rawScore === '' || rawScore === null || rawScore === undefined) {
    errors.push('Score is required.');
  } else {
    score = Number(rawScore);
    if (isNaN(score)) {
      errors.push(`Score "${rawScore}" is not a valid number.`);
      score = null;
    } else if (score < 0 || score > maxMarks) {
      errors.push(`Score ${score} is out of range (must be between 0 and ${maxMarks}).`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    learner_id: matchedLearner ? matchedLearner.id : null,
    admission_no,
    learner_name: learner_name || (matchedLearner ? matchedLearner.full_name : ''),
    score,
    remarks
  };
}

/**
 * Parse an uploaded marks Excel buffer and validate rows against class learners
 * @param {Buffer} buffer
 * @param {Array} classLearners
 * @param {number} maxMarks
 * @param {string} format Input extension (`.xlsx` or `.csv`)
 * @returns {{ rows: Array, validCount: number, errorCount: number }}
 */
async function parseMarksExcel(buffer, classLearners = [], maxMarks = 100, format = '.xlsx') {
  const workbook = new ExcelJS.Workbook();
  if (format.toLowerCase() === '.csv') {
    await workbook.csv.read(Readable.from([buffer]));
  } else {
    await workbook.xlsx.load(buffer);
  }
  const worksheet = workbook.worksheets[0];
  if (!worksheet) {
    throw new Error('Excel workbook contains no sheets.');
  }
  const headers = worksheet.getRow(1).values.slice(1).map((value) => String(value ?? '').trim());
  if (!headers.some(Boolean)) throw new Error('Excel workbook has no header row.');
  const cellValue = (value) => {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') {
      if (Array.isArray(value.richText)) return value.richText.map(part => part.text || '').join('');
      if (value.text !== undefined) return value.text;
      // Do not evaluate formulas from an uploaded workbook.
      if (value.formula || value.sharedFormula) return '';
      return '';
    }
    return value;
  };

  const seen = new Set();
  const rows = [];
  let validCount = 0;
  let errorCount = 0;

  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber++) {
    const excelRow = worksheet.getRow(rowNumber);
    const raw = {};
    headers.forEach((header, index) => {
      if (header) raw[header] = cellValue(excelRow.getCell(index + 1).value);
    });
    // Skip completely empty rows
    const values = Object.values(raw).filter(v => v !== null && v !== '');
    if (values.length === 0) continue;

    const validated = validateImportRow(raw, classLearners, maxMarks, seen);
    const resultRow = {
      row_number: rowNumber,
      ...validated
    };

    if (resultRow.valid) {
      validCount++;
    } else {
      errorCount++;
    }

    rows.push(resultRow);
  }

  return { rows, validCount, errorCount };
}

module.exports = {
  generateMarksTemplate,
  validateImportRow,
  parseMarksExcel
};
