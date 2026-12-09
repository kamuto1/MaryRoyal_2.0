import { describe, expect, it } from 'vitest';
import { PDFParse } from 'pdf-parse';
import { createClassTimetablePdf } from '../../src/lib/class-timetable-pdf.js';
import { periodsForSection } from '../../src/lib/school-sections.js';

describe('class timetable PDF', () => {
  it('creates a landscape, branded timetable with the class schedule and breaks', async () => {
    const periods = periodsForSection('lower');
    const pdf = await createClassTimetablePdf({
      classInfo: { name: 'Grade 3', class_teacher_name: 'Mary Teacher' },
      sectionLabel: 'Lower Classes',
      periods,
      days: [
        { id: 1, name: 'Monday' },
        { id: 2, name: 'Tuesday' },
        { id: 3, name: 'Wednesday' },
        { id: 4, name: 'Thursday' },
        { id: 5, name: 'Friday' }
      ],
      slots: [{
        day_of_week: 1,
        start_time: '08:20:00',
        end_time: '08:55:00',
        subject_name: 'Mathematics',
        teacher_name: 'Mary Teacher'
      }]
    });

    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const parser = new PDFParse({ data: pdf });
    let result;
    try {
      result = await parser.getText();
    } finally {
      await parser.destroy();
    }
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0].text).toContain('MARY ROYAL SCHOOL');
    expect(result.pages[0].text).toContain('P.O. Box 7774 - 40100, Kisumu - Kenya');
    expect(result.pages[0].text).toContain('Grade 3');
    expect(result.pages[0].text).toContain('Lower Classes');
    expect(result.pages[0].text).toContain('Mathematics');
    expect(result.pages[0].text).toContain('08:20-08:55');
    expect(result.pages[0].text).toContain('Short Break');
    expect(result.pages[0].text).toContain('Lunch Break');
  });

  it('uses the section schedule supplied for Junior School', async () => {
    const periods = periodsForSection('jss');
    const pdf = await createClassTimetablePdf({
      classInfo: { name: 'Grade 7', class_teacher_name: 'Teacher' },
      sectionLabel: 'Junior School (JSS)',
      periods,
      days: [{ id: 1, name: 'Monday' }],
      slots: []
    });
    const parser = new PDFParse({ data: pdf });
    let result;
    try {
      result = await parser.getText();
    } finally {
      await parser.destroy();
    }

    expect(result.pages[0].text).toContain('Junior School (JSS)');
    expect(result.pages[0].text).toContain('08:00-08:40');
    expect(result.pages[0].text.replace(/\s+/g, ' ')).toContain('Games / Activities');
  });
});
