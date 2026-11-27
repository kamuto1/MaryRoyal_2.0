import { describe, expect, it } from 'vitest';
import curriculumDashboard from '../../src/lib/curriculum-dashboard.js';

const { buildCoverageStats, groupCoverageByGrade } = curriculumDashboard;

describe('Curriculum coverage dashboard', () => {
  it('uses active assistant lessons and their completions for class-subject progress', () => {
    const classSubjects = [{
      class_id: 'class-1',
      class_name: 'Grade 1',
      grade: 1,
      subject_id: 'subject-1',
      subject_name: 'Christian Religious Education',
      total_weeks: 0,
      confirmed_weeks: 0
    }];
    const assistantLessons = [
      {
        scheme_id: 'scheme-2027',
        scheme_grade: 1,
        scheme_subject: 'CRE',
        scheme_year: 2027,
        scheme_status: 'active',
        lesson_id: 'lesson-1',
        lesson_type: 'teaching',
        strand: 'Creation',
        sub_strand: 'Our world',
        outcomes: 'Describe the world',
        completion_count: 1,
        completed_at: '2027-01-12T09:00:00Z'
      },
      {
        scheme_id: 'scheme-2027',
        scheme_grade: 1,
        scheme_subject: 'CRE',
        scheme_year: 2027,
        scheme_status: 'active',
        lesson_id: 'lesson-2',
        lesson_type: 'teaching',
        strand: 'Creation',
        sub_strand: 'Care for the world',
        outcomes: 'Explain how to care for the world',
        completion_count: 0,
        completed_at: null
      },
      {
        scheme_id: 'old-scheme',
        scheme_grade: 1,
        scheme_subject: 'CRE',
        scheme_year: 2026,
        scheme_status: 'archived',
        lesson_id: 'old-lesson',
        lesson_type: 'teaching',
        strand: 'Old curriculum',
        sub_strand: 'Archived strand',
        outcomes: 'Archived outcome',
        completion_count: 1,
        completed_at: '2026-03-12T09:00:00Z'
      }
    ];

    const [progress] = buildCoverageStats(classSubjects, assistantLessons);

    expect(progress).toMatchObject({
      total_lessons: 2,
      completed_lessons: 1,
      awaiting_approval: false,
      percentage: 50,
      last_update: '2027-01-12T09:00:00Z'
    });
  });

  it('keeps class-subjects without lessons or confirmed weeks awaiting curriculum', () => {
    const [progress] = buildCoverageStats([{
      class_id: 'class-2',
      class_name: 'Grade 2',
      grade: 2,
      subject_id: 'subject-2',
      subject_name: 'Mathematics',
      total_weeks: 0,
      confirmed_weeks: 0
    }], []);

    expect(progress.awaiting_approval).toBe(true);
    expect(progress.percentage).toBe(0);
  });

  it('groups class-subject progress by grade and calculates weighted totals', () => {
    const groups = groupCoverageByGrade([
      { grade: 4, class_name: 'Grade 4 A', subject_name: 'English', total_weeks: 0, confirmed_weeks: 0, total_lessons: 4, completed_lessons: 2, awaiting_approval: false },
      { grade: 4, class_name: 'Grade 4 B', subject_name: 'Mathematics', total_weeks: 0, confirmed_weeks: 0, total_lessons: 2, completed_lessons: 1, awaiting_approval: false },
      { grade: 5, class_name: 'Grade 5', subject_name: 'Science', total_weeks: 2, confirmed_weeks: 1, total_lessons: 0, completed_lessons: 0, awaiting_approval: false }
    ]);

    expect(groups).toMatchObject([
      { grade: 4, label: 'Grade 4', class_subjects: 2, total_lessons: 6, completed_lessons: 3, percentage: 50 },
      { grade: 5, label: 'Grade 5', class_subjects: 1, total_weeks: 2, confirmed_weeks: 1, percentage: 50 }
    ]);
    expect(groups[0].rows.map(row => row.subject_name)).toEqual(['English', 'Mathematics']);
  });
});
