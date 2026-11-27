'use strict';

const HEADERS = [
  'lesson_id', 'subject', 'term', 'year', 'week', 'lesson_no', 'type', 'strand',
  'sub_strand', 'outcomes', 'key_questions', 'learning_experiences', 'competencies',
  'values', 'resources', 'assessment', 'source'
];

const HEADER_LABELS = {
  lesson_id: 'Lesson ID', subject: 'Subject / learning area', term: 'Term', year: 'Academic year',
  week: 'Week', lesson_no: 'Lesson number', type: 'Lesson type', strand: 'Strand',
  sub_strand: 'Sub-strand / lesson title', outcomes: 'Learning outcomes',
  key_questions: 'Key inquiry questions', learning_experiences: 'Learning experiences',
  competencies: 'Core competencies', values: 'Values', resources: 'Learning resources',
  assessment: 'Assessment', source: 'Source reference'
};

const HEADER_ALIASES = Object.fromEntries(Object.entries(HEADER_LABELS)
  .flatMap(([key, label]) => [[key, key], [label.toLowerCase(), key]]));

const REQUIRED_CONTENT = [
  'lesson_id', 'term', 'year', 'week', 'lesson_no', 'type', 'strand',
  'sub_strand', 'outcomes', 'learning_experiences', 'assessment', 'source'
];

function parseRows(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('The CSV file is empty.');
  }

  const text = input.charCodeAt(0) === 0xFEFF ? input.slice(1) : input;
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let quoteClosed = false;

  const finishField = () => {
    row.push(field);
    field = '';
    quoteClosed = false;
  };
  const finishRow = () => {
    finishField();
    if (row.some(value => value.trim() !== '')) rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          quoteClosed = true;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      if (field.length !== 0 || quoteClosed) throw new Error('The CSV contains a misplaced quote.');
      quoted = true;
    } else if (char === ',') {
      finishField();
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      finishRow();
    } else if (quoteClosed && char !== ' ' && char !== '\t') {
      throw new Error('The CSV contains text after a closing quote.');
    } else if (!quoteClosed) {
      field += char;
    }
  }

  if (quoted) throw new Error('The CSV contains an unclosed quoted field.');
  if (field.length || row.length) finishRow();
  return rows;
}

function parseCurriculumCsv(input, selectedGrade = null) {
  const rows = parseRows(input);
  if (rows.length < 2) throw new Error('The CSV must include a header and at least one lesson.');
  if (rows.length > 10001) throw new Error('A curriculum CSV cannot contain more than 10,000 lessons.');

  const headers = rows[0].map(value => {
    const normalized = value.trim().replace(/^\uFEFF/, '').toLowerCase();
    return HEADER_ALIASES[normalized] || normalized;
  });
  const legacyHeaders = HEADERS.filter(header => header !== 'subject');
  if (new Set(headers).size !== headers.length
      || ![HEADERS, legacyHeaders].some(expected =>
        headers.length === expected.length && expected.every(header => headers.includes(header)))) {
    throw new Error(`The CSV must contain these columns: ${HEADERS.map(header => HEADER_LABELS[header]).join(', ')}.`);
  }

  const indexes = Object.fromEntries(headers.map((header, index) => [header, index]));
  const ids = new Set();
  const expectedGrade = selectedGrade == null ? null : Number(selectedGrade);
  if (expectedGrade !== null
      && (!Number.isInteger(expectedGrade) || expectedGrade < 0 || expectedGrade > 9)) {
    throw new Error('Choose a valid grade from PG / PP1 / PP2 to Grade 9.');
  }
  let grade = expectedGrade;
  let year;
  const groups = new Map();
  const subjectNamesByCode = new Map();
  const subjectCodesByName = new Map();
  const lessons = rows.slice(1).map((cells, rowIndex) => {
    if (cells.length !== headers.length) {
      throw new Error(`Row ${rowIndex + 2} has ${cells.length} columns; expected ${headers.length}.`);
    }
    const record = Object.fromEntries(HEADERS.map(header => [
      header, indexes[header] === undefined ? '' : cells[indexes[header]].trim()
    ]));
    for (const header of REQUIRED_CONTENT) {
      if (!record[header]) throw new Error(`Row ${rowIndex + 2} is missing ${header}.`);
    }

    const match = record.lesson_id.match(/^G(\d+)-([A-Z0-9]+)-T(\d+)-W(\d+)-L(\d+)$/i);
    if (!match) throw new Error(`Row ${rowIndex + 2} has an invalid lesson_id.`);
    const rowGrade = Number(match[1]);
    const rowSubjectCode = match[2].toUpperCase();
    const term = Number(record.term);
    const rowYear = Number(record.year);
    const week = Number(record.week);
    const lessonNo = Number(record.lesson_no);
    if (!Number.isInteger(rowGrade) || rowGrade < 0 || rowGrade > 9
        || !Number.isInteger(term) || term < 1 || term > 3
        || !Number.isInteger(rowYear) || rowYear < 2000 || rowYear > 2100
        || !Number.isInteger(week) || week < 1 || week > 52
        || !Number.isInteger(lessonNo) || lessonNo < 1
        || Number(match[3]) !== term || Number(match[4]) !== week || Number(match[5]) !== lessonNo) {
      throw new Error(`Row ${rowIndex + 2} has lesson metadata that does not match its lesson_id.`);
    }

    if (grade === null) {
      grade = rowGrade;
      year = rowYear;
    } else if (grade !== rowGrade) {
      throw new Error(`Row ${rowIndex + 2} belongs to Grade ${rowGrade}, not the selected Grade ${grade}.`);
    }
    if (year === undefined) {
      year = rowYear;
    } else if (year !== rowYear) {
      throw new Error('All lessons in one CSV must belong to the same academic year.');
    }
    if (ids.has(record.lesson_id)) throw new Error(`Duplicate lesson_id: ${record.lesson_id}.`);
    ids.add(record.lesson_id);

    record.term = term;
    record.year = rowYear;
    record.week = week;
    record.lesson_no = lessonNo;
    record.type = record.type.toLowerCase();
    if (!['teaching', 'assessment'].includes(record.type)) {
      throw new Error(`Row ${rowIndex + 2} has an unsupported lesson type.`);
    }
    if (record.subject) {
      const subjectName = record.subject.trim();
      const normalizedName = subjectName.toLowerCase();
      const existingName = subjectNamesByCode.get(rowSubjectCode);
      const existingCode = subjectCodesByName.get(normalizedName);
      if ((existingName && existingName.toLowerCase() !== normalizedName)
          || (existingCode && existingCode !== rowSubjectCode)) {
        throw new Error(`Row ${rowIndex + 2} has a subject name that does not match its lesson_id.`);
      }
      subjectNamesByCode.set(rowSubjectCode, existingName || subjectName);
      subjectCodesByName.set(normalizedName, rowSubjectCode);
      const key = normalizedName;
      if (!groups.has(key)) {
        groups.set(key, { subject: subjectName, subjectCode: rowSubjectCode, year: rowYear, lessons: [] });
      }
      groups.get(key).lessons.push(record);
    } else {
      const key = rowSubjectCode;
      if (!groups.has(key)) {
        groups.set(key, { subject: '', subjectCode: rowSubjectCode, year: rowYear, lessons: [] });
      }
      groups.get(key).lessons.push(record);
    }
    return record;
  });

  const subjectCodes = [...new Set(lessons.map(lesson =>
    lesson.lesson_id.match(/^G\d+-([A-Z0-9]+)-/i)[1].toUpperCase()
  ))];
  return {
    grade,
    subjectCode: subjectCodes.length === 1 ? subjectCodes[0] : null,
    year,
    lessons,
    groups: [...groups.values()]
  };
}

function serializeCurriculumCsv(lessons = []) {
  const escapeValue = value => {
    const text = value == null ? '' : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [
    HEADERS.map(header => escapeValue(HEADER_LABELS[header])).join(','),
    ...lessons.map(lesson => HEADERS.map(header => escapeValue(lesson[header])).join(','))
  ];
  return `${lines.join('\r\n')}\r\n`;
}

module.exports = { HEADERS, HEADER_LABELS, parseCurriculumCsv, serializeCurriculumCsv };
