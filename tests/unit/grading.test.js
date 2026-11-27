import { describe, it, expect } from 'vitest';
import { calculateGrade } from '../../src/lib/grading.js';

describe('CBE Summative Grading Formula (Section 10.3)', () => {
  const boundaries = [
    { score: 0, expected: 'BE2' },
    { score: 9.9, expected: 'BE2' },
    { score: 10, expected: 'BE1' },
    { score: 20.9, expected: 'BE1' },
    { score: 21, expected: 'AE2' },
    { score: 30.9, expected: 'AE2' },
    { score: 31, expected: 'AE1' },
    { score: 40.9, expected: 'AE1' },
    { score: 41, expected: 'ME2' },
    { score: 57.9, expected: 'ME2' },
    { score: 58, expected: 'ME1' },
    { score: 74.9, expected: 'ME1' },
    { score: 75, expected: 'EE2' },
    { score: 89.9, expected: 'EE2' },
    { score: 90, expected: 'EE1' },
    { score: 100, expected: 'EE1' },
  ];

  boundaries.forEach(({ score, expected }) => {
    it(`evaluates boundary score ${score} to grade ${expected}`, () => {
      const result = calculateGrade(score, 100);
      expect(result.grade).toBe(expected);
    });
  });

  it('handles custom maxMarks proportionally', () => {
    // 45 out of 50 is 90% -> EE1
    expect(calculateGrade(45, 50).grade).toBe('EE1');
    // 5 out of 50 is 10% -> BE1
    expect(calculateGrade(5, 50).grade).toBe('BE1');
    // 4 out of 50 is 8% -> BE2
    expect(calculateGrade(4, 50).grade).toBe('BE2');
  });

  it('handles null, undefined, or empty values safely', () => {
    expect(calculateGrade(null).grade).toBe('-');
    expect(calculateGrade(undefined).grade).toBe('-');
    expect(calculateGrade('').grade).toBe('-');
  });
});
