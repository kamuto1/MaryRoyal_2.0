import { describe, it, expect } from 'vitest';

describe('Syllabus Coverage Calculations (Section 7.7)', () => {
  function calculateCoverage(totalSubStrands, coveredCount) {
    if (!totalSubStrands || totalSubStrands <= 0) {
      return { total: 0, covered: 0, percentage: 0 };
    }
    const covered = Math.min(Math.max(0, coveredCount || 0), totalSubStrands);
    const percentage = Math.round((covered / totalSubStrands) * 1000) / 10;
    return {
      total: totalSubStrands,
      covered,
      percentage
    };
  }

  it('calculates coverage percentage accurately to 1 decimal place', () => {
    expect(calculateCoverage(10, 7).percentage).toBe(70);
    expect(calculateCoverage(24, 8).percentage).toBe(33.3);
    expect(calculateCoverage(24, 24).percentage).toBe(100);
    expect(calculateCoverage(15, 0).percentage).toBe(0);
  });

  it('handles zero or null sub-strands safely without division by zero', () => {
    expect(calculateCoverage(0, 0).percentage).toBe(0);
    expect(calculateCoverage(null, 5).percentage).toBe(0);
  });

  it('identifies subjects behind schedule (< 40% completion)', () => {
    const subjects = [
      { name: 'Math', total: 20, covered: 6 }, // 30% -> behind
      { name: 'English', total: 20, covered: 14 }, // 70% -> on track
      { name: 'Science', total: 10, covered: 3 } // 30% -> behind
    ];

    const behind = subjects
      .map(s => ({ ...s, ...calculateCoverage(s.total, s.covered) }))
      .filter(s => s.total > 0 && s.percentage < 40);

    expect(behind.length).toBe(2);
    expect(behind.map(b => b.name)).toEqual(['Math', 'Science']);
  });
});
