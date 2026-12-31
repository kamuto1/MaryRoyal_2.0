import { describe, expect, it } from 'vitest';
import { createDailyRegisterPdf } from '../../src/lib/daily-register-pdf.js';

describe('daily register PDF download', () => {
  it('creates a named, readable PDF with class and learner attendance', async () => {
    const pdf = await createDailyRegisterPdf({
      date: '2027-01-20', totalLearners: 1, totalPresent: 1, totalAbsent: 0, totalNotRecorded: 0,
      classes: [{ class_name: 'Grade 4', status: 'Recorded', class_teacher: 'Teacher One', learners: [{ admission_no: 'L0001', full_name: 'Learner One', status: 'Present' }] }]
    });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(1000);
  });

  it('keeps the whole-school download to one summary page', async () => {
    const pdf = await createDailyRegisterPdf({
      date: '2027-01-20', totalLearners: 1, totalPresent: 1, totalAbsent: 0, totalNotRecorded: 0, summaryOnly: true,
      classes: [{ class_name: 'Grade 4', learners: [{ status: 'Present' }] }]
    });
    expect(pdf.toString('latin1')).toMatch(/\/Count 1\b/);
  });
});
