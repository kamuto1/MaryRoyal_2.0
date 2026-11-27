'use strict';

const LESSON_PATTERN = /^#### (G(\d+)-([A-Z0-9]+)-T(\d+)-W(\d+)-L(\d+))\s*$/gm;

function metadata(block, label) {
  const match = block.match(new RegExp(`^- \\*\\*${label}:\\*\\* (.+)$`, 'm'));
  return match ? match[1].trim() : '';
}

function section(block, title) {
  const heading = new RegExp(`^\\*\\*${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\*\\*\\s*$`, 'm');
  const match = heading.exec(block);
  if (!match) return '';
  const start = match.index + match[0].length;
  const remainder = block.slice(start);
  const end = remainder.search(/^(?:\*\*[^*\r\n][^\r\n]*\*\*|---|### )/m);
  return (end < 0 ? remainder : remainder.slice(0, end)).trim();
}

function cleanSection(value) {
  return String(value || '').split(/\r?\n/)
    .map(line => line.trim()
      .replace(/^[-*]\s+/, '')
      .replace(/^•\s*/, '')
      .replace(/\*\*([a-z])\.\*\*/gi, '$1.'))
    .filter(Boolean)
    .join('\n')
    .trim();
}

function parseCurriculumMarkdown(input, expectedGrade) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('The curriculum Markdown file is empty.');
  }

  const text = input.charCodeAt(0) === 0xFEFF ? input.slice(1) : input;
  const gradeMatch = text.match(/^# Grade (\d+) Curriculum\b/m);
  if (!gradeMatch) throw new Error('The Markdown file must start with a Grade curriculum heading.');

  const grade = Number(gradeMatch[1]);
  if (!Number.isInteger(grade) || grade < 0 || grade > 9
      || (expectedGrade != null && grade !== Number(expectedGrade))) {
    throw new Error(`The curriculum file does not match the selected Grade ${expectedGrade}.`);
  }

  const matches = [...text.matchAll(LESSON_PATTERN)];
  if (!matches.length) throw new Error('The Markdown file contains no curriculum lesson records.');

  const ids = new Set();
  const groups = new Map();
  for (let index = 0; index < matches.length; index++) {
    const match = matches[index];
    const [, lessonId, rowGrade, subjectCode, term, week, lessonNo] = match;
    const end = index + 1 < matches.length ? matches[index + 1].index : text.length;
    const nextSubjectHeading = text.slice(match.index + match[0].length, end).search(/^### /m);
    const blockEnd = nextSubjectHeading < 0
      ? end
      : match.index + match[0].length + nextSubjectHeading;
    const block = text.slice(match.index + match[0].length, blockEnd);
    const record = {
      lesson_id: lessonId,
      subject_id: metadata(block, 'Subject ID').replace(/^`|`$/g, ''),
      subject: metadata(block, 'Subject'),
      term: Number(metadata(block, 'Term')),
      year: Number(metadata(block, 'Year')),
      week: Number(metadata(block, 'Week')),
      lesson_no: Number(metadata(block, 'Lesson number')),
      type: metadata(block, 'Lesson type').toLowerCase(),
      strand: metadata(block, 'Strand'),
      sub_strand: metadata(block, 'Sub-strand'),
      outcomes: cleanSection(section(block, 'Specific Learning Outcomes')),
      key_questions: cleanSection(section(block, 'Key Inquiry Questions')),
      competencies: cleanSection(section(block, 'Core Competencies')),
      values: cleanSection(section(block, 'Values and Pertinent and Contemporary Issues')),
      learning_experiences: cleanSection(section(block, 'Learning Experiences')),
      resources: cleanSection(section(block, 'Learning Resources')),
      assessment: cleanSection(section(block, 'Suggested Assessment')),
      source: (block.match(/^\*\*Source:\*\*\s*(.+)$/m) || [])[1]?.trim() || ''
    };

    const idMatches = lessonId.match(/^G(\d+)-([A-Z0-9]+)-T(\d+)-W(\d+)-L(\d+)$/);
    if (!idMatches || Number(rowGrade) !== grade || Number(idMatches[1]) !== grade
        || idMatches[2] !== subjectCode || record.subject_id !== subjectCode
        || !record.subject) {
      throw new Error(`Lesson ${lessonId} has inconsistent grade or subject identifiers.`);
    }
    if (ids.has(lessonId)) throw new Error(`Duplicate lesson ID: ${lessonId}.`);
    ids.add(lessonId);

    [record.term, record.week, record.lesson_no].forEach((value, i) => {
      const expected = Number(idMatches[i + 3]);
      if (!Number.isInteger(value) || value !== expected) {
        throw new Error(`Lesson ${lessonId} has metadata that does not match its ID.`);
      }
    });
    if (!Number.isInteger(record.year) || record.year < 2000 || record.year > 2100
        || !['teaching', 'assessment'].includes(record.type)) {
      throw new Error(`Lesson ${lessonId} has invalid year or lesson type metadata.`);
    }

    const key = `${subjectCode}\u0000${record.subject}`;
    if (!groups.has(key)) {
      groups.set(key, { subject: record.subject, subjectCode, year: record.year, lessons: [] });
    }
    const group = groups.get(key);
    if (group.year !== record.year) throw new Error(`Subject ${record.subject} contains multiple years.`);
    if (record.subject !== group.subject) throw new Error(`Subject ID ${subjectCode} maps to multiple names.`);
    group.lessons.push(record);
  }

  return { grade, groups: [...groups.values()] };
}

module.exports = { parseCurriculumMarkdown };
