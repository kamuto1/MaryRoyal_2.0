import { describe, it, expect } from 'vitest';
import { generateSmartTimetable, validateTimetable } from '../../src/lib/timetable_engine.js';

const slot = (overrides = {}) => ({
  class_id: 'class-a',
  subject_id: 'subject-1',
  teacher_id: 'teacher-1',
  day_of_week: 1,
  start_time: '08:00',
  end_time: '08:40',
  class_name: 'Grade 4',
  subject_name: 'Mathematics',
  teacher_name: 'Alice Njeri',
  ...overrides
});

describe('Timetable rule engine', () => {
  it('accepts a clash-free timetable', () => {
    const result = validateTimetable([
      slot(),
      slot({ start_time: '08:40', end_time: '09:20', subject_id: 'subject-2' })
    ]);
    expect(result.valid).toBe(true);
  });

  it('names the teacher in a double-booking clash', () => {
    const result = validateTimetable([slot(), slot({ class_id: 'class-b', class_name: 'Grade 5' })]);
    expect(result.valid).toBe(false);
    expect(result.errors.map(e => e.type)).toContain('teacher_double_booking');
    expect(result.errors.find(e => e.type === 'teacher_double_booking').message).toContain('Alice Njeri');
  });

  it('names the class in a double-booking clash', () => {
    const result = validateTimetable([slot(), slot({ teacher_id: 'teacher-2', subject_id: 'subject-2' })]);
    expect(result.errors.map(e => e.type)).toContain('class_double_booking');
    expect(result.errors.find(e => e.type === 'class_double_booking').message).toContain('Grade 4');
  });

  it('reports a subject allocation mismatch', () => {
    const result = validateTimetable([slot()], [
      { class_id: 'class-a', subject_id: 'subject-1', periods_per_week: 5, subject_name: 'Mathematics', class_name: 'Grade 4' }
    ]);
    const mismatch = result.errors.find(e => e.type === 'subject_allocation_mismatch');
    expect(mismatch).toBeDefined();
    expect(mismatch.message).toContain('1 scheduled periods, expected 5');
  });

  it('reports four consecutive lessons as a fatigue clash', () => {
    const slots = [
      slot({ start_time: '08:00', end_time: '08:40', teacher_id: 'teacher-2' }),
      slot({ start_time: '08:40', end_time: '09:20', teacher_id: 'teacher-2' }),
      slot({ start_time: '09:20', end_time: '10:00', teacher_id: 'teacher-2' }),
      slot({ start_time: '10:00', end_time: '10:40', teacher_id: 'teacher-2' })
    ];
    const result = validateTimetable(slots);
    expect(result.errors.map(e => e.type)).toContain('consecutive_lessons_exceeded');
  });

  it('detects partial time overlaps even when lessons have different start times', () => {
    const result = validateTimetable([
      slot({ start_time: '08:00', end_time: '08:40' }),
      slot({ class_id: 'class-b', start_time: '08:30', end_time: '09:10' })
    ]);

    expect(result.errors.map(error => error.type)).toContain('teacher_double_booking');
  });

  it('uses the selected section schedule and allows custom lesson times', () => {
    const lower = generateSmartTimetable({
      section: 'lower',
      lessonsPerWeek: 1,
      subjects: ['English']
    });
    const junior = generateSmartTimetable({
      section: 'jss',
      lessonsPerWeek: 1,
      subjects: ['English'],
      periods: [{ start: '09:15', end: '09:55', label: 'Lesson 1' }]
    });

    expect(lower.slots[0].start_time).toBe('08:20:00');
    expect(junior.slots[0].start_time).toBe('09:15:00');
  });
});
