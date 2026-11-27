/**
 * Daily register: 10:00 Africa/Nairobi rule, fake clock and compiled fields.
 */
import { describe, it, expect } from 'vitest';
import {
  isSchoolDay,
  getDailyRegisterStatus,
  compileDailyRegister
} from '../../src/lib/daily_register.js';

// 27 November 2026 is a Friday; 28 November is a Saturday.
const SCHOOL_DAY = '2026-11-27';
const WEEKEND = '2026-11-28';

describe('Daily register clock and compilation', () => {
  it('excludes the 2027 Easter public holidays', () => {
    expect(isSchoolDay(new Date(2027, 2, 26, 12))).toBe(false);
    expect(isSchoolDay(new Date(2027, 2, 29, 12))).toBe(false);
  });

  it('treats a Friday as a school day and Saturday as a holiday', () => {
    expect(isSchoolDay(new Date(2026, 10, 27, 12))).toBe(true);
    expect(isSchoolDay(new Date(2026, 10, 28, 12))).toBe(false);
  });

  it('shows no indicator before 10:00 EAT', async () => {
    const status = await getDailyRegisterStatus(SCHOOL_DAY, '09:59');
    expect(status.status).toBe('before_10');
    expect(status.isDue).toBe(false);
    expect(status.indicatorText).toBeNull();
  });

  it('shows the download indicator at exactly 10:00 EAT', async () => {
    const status = await getDailyRegisterStatus(SCHOOL_DAY, '10:00');
    expect(status.status).toBe('due');
    expect(status.isDue).toBe(true);
    expect(status.indicatorText).toBe('Download due');
  });

  it('suppresses the indicator on a weekend', async () => {
    const status = await getDailyRegisterStatus(WEEKEND, '10:30');
    expect(status.status).toBe('holiday_or_weekend');
    expect(status.isDue).toBe(false);
  });

  it('compiles class summary fields used by the print view', async () => {
    const data = await compileDailyRegister(SCHOOL_DAY);
    expect(Array.isArray(data.classes)).toBe(true);
    for (const cls of data.classes) {
      expect(cls).toHaveProperty('class_teacher');
      expect(typeof cls.enrolled).toBe('number');
      expect(typeof cls.present).toBe('number');
      expect(typeof cls.absent).toBe('number');
      expect(['Recorded', 'Not recorded']).toContain(cls.status);
    }
  });
});
