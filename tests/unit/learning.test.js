import { describe, expect, it } from 'vitest';
import learning from '../../src/lib/learning.js';

const { gradeObjectiveQuestions, normalizeAnswer, parseYoutubeVideoId } = learning;

describe('YouTube video URL validation', () => {
  it('supports normal watch, short, Shorts, and privacy embed URLs', () => {
    expect(parseYoutubeVideoId('https://www.youtube.com/watch?v=AbcDef_1234&t=25')).toBe('AbcDef_1234');
    expect(parseYoutubeVideoId('https://youtu.be/AbcDef_1234?feature=shared')).toBe('AbcDef_1234');
    expect(parseYoutubeVideoId('https://m.youtube.com/shorts/AbcDef_1234')).toBe('AbcDef_1234');
    expect(parseYoutubeVideoId('https://www.youtube-nocookie.com/embed/AbcDef_1234')).toBe('AbcDef_1234');
  });

  it('rejects non-YouTube hosts, insecure URLs, malformed IDs, and embed HTML', () => {
    expect(parseYoutubeVideoId('https://youtube.com.evil.example/watch?v=AbcDef_1234')).toBeNull();
    expect(parseYoutubeVideoId('http://youtube.com/watch?v=AbcDef_1234')).toBeNull();
    expect(parseYoutubeVideoId('https://youtube.com/watch?v=short')).toBeNull();
    expect(parseYoutubeVideoId('<iframe src="https://youtube.com/embed/AbcDef_1234"></iframe>')).toBeNull();
  });
});

describe('objective marking', () => {
  const questions = [
    { id: 'q1', question_type: 'multiple_choice', marks: 2, accepted_answers: ['B'] },
    { id: 'q2', question_type: 'true_false', marks: 1, accepted_answers: ['True'] },
    { id: 'q3', question_type: 'short_answer', marks: 3, accepted_answers: ['water cycle', 'The water cycle'] }
  ];

  it('matches exact answers case-insensitively, normalizes spaces, and totals marks', () => {
    expect(gradeObjectiveQuestions(questions, { q1: 'b', q2: ' TRUE ', q3: 'water   cycle' }))
      .toEqual({ gradable: true, score: 6, maxMarks: 6, answered: 3, complete: true });
  });

  it('routes written work to teacher marking and treats unanswered work as incorrect', () => {
    expect(gradeObjectiveQuestions([
      { id: 'q1', question_type: 'written', marks: 10, accepted_answers: [] }
    ], { q1: 'An essay' }).gradable).toBe(false);
    expect(gradeObjectiveQuestions(questions, { q1: 'B' }))
      .toMatchObject({ gradable: true, score: 2, maxMarks: 6, answered: 1, complete: false });
  });

  it('uses the same Unicode normalization for learner input and teacher keys', () => {
    expect(normalizeAnswer('  KISWAHILI   ')).toBe('kiswahili');
  });

  it('marks multiple response and matching answers without depending on selection order', () => {
    expect(gradeObjectiveQuestions([
      { id: 'multi', question_type: 'multiple_response', marks: 2, accepted_answers: [['A', 'C']] },
      { id: 'match', question_type: 'matching', marks: 3, accepted_answers: [{ one: '1', two: '2' }] }
    ], { multi: ['C', 'A'], match: { two: '2', one: '1' } }))
      .toMatchObject({ gradable: true, score: 5, maxMarks: 5, complete: true });
  });
});
