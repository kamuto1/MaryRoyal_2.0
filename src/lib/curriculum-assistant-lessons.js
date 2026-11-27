'use strict';

const { sameSubject } = require('./subject-aliases');

function curriculumLessonKey(schemeId, lessonId) {
  return `${schemeId}::${lessonId}`;
}

function parseCurriculumLessonKey(value) {
  const key = String(value || '');
  const separator = key.indexOf('::');
  if (separator <= 0 || separator === key.length - 2) return null;
  return {
    schemeId: key.slice(0, separator),
    lessonId: key.slice(separator + 2)
  };
}

function activeCurriculumLessons(rows, grade, subjectName) {
  const candidates = rows
    .filter(row => String(row.scheme_grade ?? row.grade) === String(grade))
    .filter(row => !row.scheme_status || row.scheme_status === 'active')
    .filter(row => row.lesson_type === 'teaching' && String(row.outcomes || '').trim())
    .filter(row => sameSubject(row.scheme_subject || row.subject, subjectName))
    .sort((a, b) => {
      const yearDifference = Number(b.scheme_year || b.year || 0) - Number(a.scheme_year || a.year || 0);
      if (yearDifference) return yearDifference;
      const strandOrder = String(a.strand || '').localeCompare(String(b.strand || ''), 'en');
      if (strandOrder) return strandOrder;
      const subStrandOrder = String(a.sub_strand || '').localeCompare(String(b.sub_strand || ''), 'en');
      if (subStrandOrder) return subStrandOrder;
      return String(a.lesson_id || '').localeCompare(String(b.lesson_id || ''), 'en');
    });

  const seen = new Set();
  return candidates.filter(lesson => {
    const normalize = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const key = [
      normalize(lesson.strand),
      normalize(lesson.sub_strand),
      normalize(lesson.outcomes)
    ].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(lesson => ({
    ...lesson,
    lesson_key: curriculumLessonKey(lesson.scheme_id, lesson.lesson_id)
  }));
}

module.exports = {
  curriculumLessonKey,
  parseCurriculumLessonKey,
  activeCurriculumLessons
};
