'use strict';

function resolveWeekProgress(weekRows, gated) {
  const firstIncomplete = weekRows.find(week =>
    Number(week.completed_count) < Number(week.lesson_count));
  const lastWeek = weekRows.length ? Number(weekRows[weekRows.length - 1].week) : null;
  const currentWeek = firstIncomplete ? Number(firstIncomplete.week) : null;
  const unlockedWeek = gated ? (currentWeek ?? lastWeek) : lastWeek;

  return {
    weeks: weekRows.filter(week => unlockedWeek === null || Number(week.week) <= unlockedWeek),
    currentWeek,
    defaultWeek: gated ? (currentWeek ?? lastWeek) : (weekRows.length ? Number(weekRows[0].week) : null),
    termComplete: gated && weekRows.length > 0 && !firstIncomplete
  };
}

function isWeekUnlocked(week, currentWeek) {
  return currentWeek === null || Number(week) <= Number(currentWeek);
}

module.exports = { resolveWeekProgress, isWeekUnlocked };
