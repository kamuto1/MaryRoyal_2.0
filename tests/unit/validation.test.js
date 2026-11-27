import { describe, it, expect } from 'vitest';
import { validateRequired, sanitizeString } from '../../src/middleware/auth';

describe('Input Validation & Sanitization Helpers', () => {
  it('validates required fields presence', () => {
    const body = { username: 'testuser', role: 'teacher', full_name: '' };
    const errors = validateRequired(['username', 'role', 'full_name', 'phone'], body);

    expect(errors.length).toBe(2);
    expect(errors[0]).toContain('full name is required');
    expect(errors[1]).toContain('phone is required');
  });

  it('passes when all required fields are present', () => {
    const body = { full_name: 'Alice Wambui', role: 'teacher' };
    const errors = validateRequired(['full_name', 'role'], body);
    expect(errors.length).toBe(0);
  });

  it('sanitizes strings by trimming whitespace', () => {
    expect(sanitizeString('   hello world   ')).toBe('hello world');
    expect(sanitizeString(null)).toBe('');
    expect(sanitizeString(undefined)).toBe('');
  });

  describe('Exam Mark Validation', () => {
    function validateMark(score, maxMarks = 100) {
      if (score === null || score === undefined || score === '') {
        return { valid: false, error: 'Mark is required' };
      }
      const num = Number(score);
      if (isNaN(num)) {
        return { valid: false, error: 'Score must be a number' };
      }
      if (num < 0 || num > maxMarks) {
        return { valid: false, error: `Score must be between 0 and ${maxMarks}` };
      }
      return { valid: true, score: num };
    }

    it('accepts scores within valid range 0 to max_marks', () => {
      expect(validateMark(85, 100).valid).toBe(true);
      expect(validateMark(0, 100).valid).toBe(true);
      expect(validateMark(100, 100).valid).toBe(true);
      expect(validateMark(45.5, 50).valid).toBe(true);
    });

    it('rejects scores below 0 or above maximum', () => {
      expect(validateMark(-5, 100).valid).toBe(false);
      expect(validateMark(105, 100).valid).toBe(false);
      expect(validateMark(51, 50).valid).toBe(false);
      expect(validateMark('abc', 100).valid).toBe(false);
    });
  });
});
