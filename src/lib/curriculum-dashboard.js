'use strict';

const { activeCurriculumLessons } = require('./curriculum-assistant-lessons');

function buildCoverageStats(classSubjects, assistantLessonRows) {
  return classSubjects.map(row => {
    const lessons = activeCurriculumLessons(assistantLessonRows, row.grade, row.subject_name);
    const totalWeeks = Number(row.total_weeks) || 0;
    const confirmedWeeks = Number(row.confirmed_weeks) || 0;
    const completedLessons = lessons.filter(lesson => Number(lesson.completion_count) > 0).length;
    const totalLessons = lessons.length;
    const awaitingApproval = totalWeeks === 0 && totalLessons === 0;
    const planned = totalWeeks + totalLessons;
    const reached = confirmedWeeks + completedLessons;
    const dates = [
      row.last_week_confirmed_at,
      ...lessons.map(lesson => Number(lesson.completion_count) > 0 ? lesson.completed_at : null)
    ].filter(Boolean).sort((a, b) => new Date(b) - new Date(a));

    return {
      class_id: row.class_id,
      class_name: row.class_name,
      grade: row.grade,
      subject_id: row.subject_id,
      subject_name: row.subject_name,
      total_weeks: totalWeeks,
      confirmed_weeks: confirmedWeeks,
      total_lessons: totalLessons,
      completed_lessons: completedLessons,
      awaiting_approval: awaitingApproval,
      percentage: awaitingApproval || planned === 0 ? 0 : Math.min(100, Math.round((reached / planned) * 100)),
      last_update: dates[0] || null
    };
  });
}

function groupCoverageByGrade(coverageStats) {
  const groups = new Map();
  for (const stat of coverageStats) {
    const grade = stat.grade === null || stat.grade === undefined ? null : Number(stat.grade);
    const key = grade === null ? 'unassigned' : String(grade);
    if (!groups.has(key)) {
      groups.set(key, {
        grade,
        label: grade === null ? 'Unassigned grade' : (grade === 0 ? 'EYE' : `Grade ${grade}`),
        rows: [],
        class_subjects: 0,
        total_weeks: 0,
        confirmed_weeks: 0,
        total_lessons: 0,
        completed_lessons: 0
      });
    }

    const group = groups.get(key);
    group.rows.push(stat);
    group.class_subjects++;
    group.total_weeks += stat.total_weeks;
    group.confirmed_weeks += stat.confirmed_weeks;
    group.total_lessons += stat.total_lessons;
    group.completed_lessons += stat.completed_lessons;
  }

  return [...groups.values()]
    .sort((a, b) => (a.grade ?? Number.POSITIVE_INFINITY) - (b.grade ?? Number.POSITIVE_INFINITY))
    .map(group => {
      const planned = group.total_weeks + group.total_lessons;
      const completed = group.confirmed_weeks + group.completed_lessons;
      return {
        ...group,
        percentage: planned ? Math.min(100, Math.round((completed / planned) * 100)) : 0
      };
    });
}

module.exports = { buildCoverageStats, groupCoverageByGrade };
