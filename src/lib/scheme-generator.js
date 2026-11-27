'use strict';

/** DEC-056: the school's ten-column scheme of work layout. */
const COLUMNS = [
  'Week', 'Lesson', 'Strand', 'Sub-strand', 'Specific learning outcomes',
  'Key inquiry questions', 'Learning experiences', 'Learning resources',
  'Assessment methods', 'Reflection'
];

const BANNED_PHRASES = ['discuss the topic', 'write an essay', 'do the exercise', 'read the chapter'];

const STEPS = ['Research', 'Practice', 'Presentation', 'Assessment'];

function containsBannedPhrase(text) {
  const value = String(text || '').toLowerCase();
  return BANNED_PHRASES.some(phrase => value.includes(phrase));
}

function asLines(value, fallback) {
  if (Array.isArray(value) && value.length) return value.map(line => String(line));
  if (typeof value === 'string' && value.trim()) return value.split('\n').map(s => s.trim()).filter(Boolean);
  return fallback;
}

function shortfalls(entry) {
  const problems = [];
  const resources = asLines(entry['Learning resources'], []);
  const assessments = asLines(entry['Assessment methods'], []);
  if (resources.length < 3) problems.push('At least 3 learning resources are required.');
  if (assessments.length < 3) problems.push('At least 3 assessment checks are required.');
  if (Object.values(entry).some(value => containsBannedPhrase(value))) {
    problems.push('Banned filler wording is not allowed.');
  }
  return problems;
}

/**
 * Generate Term 1-3 schemes from an accepted curriculum tree.
 * Every curriculum line is copied exactly from the tree; no new outcome,
 * strand or sub-strand is invented.
 */
function generateSchemesForDesign(options = {}) {
  const tree = options.tree || { strands: [] };
  const lessonsPerWeek = Number(options.lessonsPerWeek);
  const weeksPerTerm = Number(options.weeksPerTerm);
  if (!Number.isInteger(lessonsPerWeek) || lessonsPerWeek < 1
      || !Number.isInteger(weeksPerTerm) || weeksPerTerm < 1) {
    throw new Error('Configure the actual teaching weeks and weekly lesson allocation before generating a scheme.');
  }

  const lessons = [];
  for (const strand of tree.strands || []) {
    for (const sub of strand.sub_strands || []) {
      const count = Number(sub.recommended_lessons) || 1;
      for (let i = 0; i < count; i += 1) {
        const appendixResources = asLines(strand.appendix_resources, null);
        const appendixAssessments = asLines(strand.appendix_assessments, null);
        const resources = appendixResources && appendixResources.length >= 3 ? appendixResources : [];
        const assessments = appendixAssessments && appendixAssessments.length >= 3 ? appendixAssessments : [];
        lessons.push({
          step: STEPS[i % STEPS.length],
          strand: `${strand.number} ${strand.title}`.trim(),
          subStrand: `${sub.number} ${sub.title}`.trim(),
          outcomes: asLines(sub.outcomes, []),
          inquiry: asLines(sub.inquiry_questions, []),
          experiences: asLines(sub.experiences, []),
          resources,
          assessments,
          sourcePage: sub.page_no || strand.page_no || null
        });
      }
    }
  }

  // The three terms must contain exactly the curriculum's lessons: split the
  // lesson list, never append filler. For 120 lessons this is 40 per term.
  const perTerm = Math.ceil(lessons.length / 3);
  const capacity = weeksPerTerm * lessonsPerWeek;
  if (perTerm > capacity) {
    throw new Error(`The curriculum requires ${perTerm} lessons per term, but the configured calendar and timetable provide ${capacity}. Review the allocation before generating schemes.`);
  }

  return [1, 2, 3].map(term => {
    const weeks = [];
    const termLessons = lessons.slice((term - 1) * perTerm, term * perTerm);
    termLessons.forEach((lesson, index) => {
      const weekNo = Math.floor(index / lessonsPerWeek) + 1;
      if (weekNo > capacity / lessonsPerWeek) return;
      weeks.push({
        [COLUMNS[0]]: weekNo,
        [COLUMNS[1]]: (index % lessonsPerWeek) + 1,
        [COLUMNS[2]]: lesson.strand,
        [COLUMNS[3]]: lesson.subStrand,
        [COLUMNS[4]]: lesson.outcomes.join('\n'),
        [COLUMNS[5]]: lesson.inquiry.join('\n'),
        [COLUMNS[6]]: lesson.experiences.join('\n'),
        [COLUMNS[7]]: lesson.resources.join('\n'),
        [COLUMNS[8]]: lesson.assessments.join('\n'),
        [COLUMNS[9]]: '',
        step: lesson.step,
        source_page: lesson.sourcePage,
        shortfalls: shortfalls({
          'Learning resources': lesson.resources.join('\n'),
          'Assessment methods': lesson.assessments.join('\n')
        })
      });
    });
    return { term, status: 'pending_approval', weeks };
  });
}

module.exports = {
  COLUMNS, BANNED_PHRASES, containsBannedPhrase, shortfalls, generateSchemesForDesign
};
