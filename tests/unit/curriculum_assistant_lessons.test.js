import { describe, expect, it } from 'vitest';
import {
  activeCurriculumLessons,
  curriculumLessonKey,
  parseCurriculumLessonKey
} from '../../src/lib/curriculum-assistant-lessons.js';

describe('Curriculum Assistant lesson selection', () => {
  it('uses active teaching strands across terms without week filtering', () => {
    const lessons = activeCurriculumLessons([
      {
        scheme_id: 'scheme-2025',
        lesson_id: 'older-version',
        scheme_grade: 4,
        scheme_subject: 'Agriculture',
        scheme_year: 2025,
        scheme_status: 'active',
        lesson_type: 'teaching',
        strand: 'Food',
        sub_strand: 'Nutrition',
        outcomes: 'Describe a balanced diet',
        term: 1,
        week: 2
      },
      {
        scheme_id: 'scheme-2026',
        lesson_id: 'term-one',
        scheme_grade: 4,
        scheme_subject: 'Agriculture and Nutrition',
        scheme_year: 2026,
        scheme_status: 'active',
        lesson_type: 'teaching',
        strand: 'Food',
        sub_strand: 'Nutrition',
        outcomes: 'Describe a balanced diet',
        term: 1,
        week: 1
      },
      {
        scheme_id: 'scheme-2026',
        lesson_id: 'term-three',
        scheme_grade: 4,
        scheme_subject: 'Agriculture and Nutrition',
        scheme_year: 2026,
        scheme_status: 'active',
        lesson_type: 'teaching',
        strand: 'Food',
        sub_strand: 'Food Safety',
        outcomes: 'Identify safe food handling',
        term: 3,
        week: 48
      },
      {
        scheme_id: 'scheme-2026',
        lesson_id: 'assessment-only',
        scheme_grade: 4,
        scheme_subject: 'Agriculture and Nutrition',
        scheme_year: 2026,
        scheme_status: 'active',
        lesson_type: 'assessment',
        strand: 'Food',
        sub_strand: 'Nutrition',
        outcomes: 'Assessment',
        term: 1,
        week: 1
      },
      {
        scheme_id: 'archived',
        lesson_id: 'inactive',
        scheme_grade: 4,
        scheme_subject: 'Agriculture and Nutrition',
        scheme_year: 2026,
        scheme_status: 'archived',
        lesson_type: 'teaching',
        strand: 'Food',
        sub_strand: 'Inactive',
        outcomes: 'Do not show',
        term: 1,
        week: 1
      }
    ], 4, 'Agriculture and Nutrition');

    expect(lessons.map(lesson => lesson.lesson_id)).toEqual(['term-three', 'term-one']);
    expect(lessons[0].lesson_key).toBe('scheme-2026::term-three');
  });

  it('matches Grade 4 learning-area titles to class subject names', () => {
    const lessons = activeCurriculumLessons([
      {
        scheme_id: 'scheme-2027',
        lesson_id: 'english-language',
        scheme_grade: 4,
        scheme_subject: 'English Language',
        scheme_year: 2027,
        scheme_status: 'active',
        lesson_type: 'teaching',
        strand: 'Reading',
        sub_strand: 'Comprehension',
        outcomes: 'Read and understand a passage'
      },
      {
        scheme_id: 'scheme-2027',
        lesson_id: 'science-and-technology',
        scheme_grade: 4,
        scheme_subject: 'Science and Technology',
        scheme_year: 2027,
        scheme_status: 'active',
        lesson_type: 'teaching',
        strand: 'Living things',
        sub_strand: 'Plants',
        outcomes: 'Describe plant needs'
      }
    ], 4, 'English');

    expect(lessons.map(lesson => lesson.lesson_id)).toEqual(['english-language']);
  });

  it('parses a selected scheme and lesson key and rejects incomplete values', () => {
    expect(curriculumLessonKey('scheme', 'lesson')).toBe('scheme::lesson');
    expect(parseCurriculumLessonKey('scheme::lesson')).toEqual({
      schemeId: 'scheme',
      lessonId: 'lesson'
    });
    expect(parseCurriculumLessonKey('scheme::')).toBeNull();
    expect(parseCurriculumLessonKey('lesson')).toBeNull();
  });
});
