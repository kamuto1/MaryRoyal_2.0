import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { resolveWeekProgress, isWeekUnlocked } = require('../../src/lib/curriculum-progress.js');

describe('curriculum week progression', () => {
  const weeks = [
    { week: 1, lesson_count: 3, completed_count: 3 },
    { week: 2, lesson_count: 3, completed_count: 1 },
    { week: 3, lesson_count: 3, completed_count: 0 }
  ];

  it('keeps the next week locked until every current-week lesson is complete', () => {
    const progress = resolveWeekProgress([
      { ...weeks[0], completed_count: 2 },
      weeks[1],
      weeks[2]
    ], true);

    expect(progress.weeks.map(week => week.week)).toEqual([1]);
    expect(progress.currentWeek).toBe(1);
    expect(progress.defaultWeek).toBe(1);
    expect(progress.termComplete).toBe(false);
  });

  it('unlocks only the next incomplete week and retains completed weeks', () => {
    const progress = resolveWeekProgress(weeks, true);

    expect(progress.weeks.map(week => week.week)).toEqual([1, 2]);
    expect(progress.currentWeek).toBe(2);
    expect(progress.defaultWeek).toBe(2);
  });

  it('opens the full term after every lesson is complete', () => {
    const progress = resolveWeekProgress(weeks.map(week => ({
      ...week,
      completed_count: week.lesson_count
    })), true);

    expect(progress.weeks.map(week => week.week)).toEqual([1, 2, 3]);
    expect(progress.termComplete).toBe(true);
    expect(progress.defaultWeek).toBe(3);
  });

  it('does not gate reviewers or developers on teacher completion state', () => {
    const progress = resolveWeekProgress(weeks, false);

    expect(progress.weeks.map(week => week.week)).toEqual([1, 2, 3]);
    expect(progress.defaultWeek).toBe(1);
  });

  it('rejects direct completion attempts in a locked future week', () => {
    expect(isWeekUnlocked(1, 1)).toBe(true);
    expect(isWeekUnlocked(2, 1)).toBe(false);
    expect(isWeekUnlocked(11, null)).toBe(true);
  });
});
