/** DEC-056: generated schemes use exact source lines and configured term lengths. */
import { describe, it, expect } from 'vitest';
import {
  COLUMNS, generateSchemesForDesign, shortfalls, BANNED_PHRASES, containsBannedPhrase
} from '../../src/lib/scheme-generator';

const tree = {
  strands: [
    {
      number: '1.0', title: 'Conservation of Resources', page_no: 10,
      appendix_resources: ['Digital resources — p.25', 'Print materials — p.25', 'Cooking tools — p.25'],
      appendix_assessments: ['Observation of learning activities — p.25', 'Written tests — p.25', 'Projects — p.25'],
      sub_strands: [
        {
          number: '1.1', title: 'Conserving animal feed: Hay', page_no: 10, recommended_lessons: 12,
          outcomes: ['Keep the feed dry'], inquiry_questions: ['How do we store feed?'],
          experiences: ['Practise hay making']
        }
      ]
    }
  ]
};

describe('Scheme generator', () => {
  it('uses the school ten-column layout in order', () => {
    expect(COLUMNS).toEqual([
      'Week', 'Lesson', 'Strand', 'Sub-strand', 'Specific learning outcomes',
      'Key inquiry questions', 'Learning experiences', 'Learning resources',
      'Assessment methods', 'Reflection'
    ]);
  });

  it('generates three terms with weeks and lessons from the design order', () => {
    const schemes = generateSchemesForDesign({ tree, lessonsPerWeek: 4, weeksPerTerm: 10 });
    expect(schemes).toHaveLength(3);
    expect(schemes.map(s => s.term)).toEqual([1, 2, 3]);
    for (const scheme of schemes) {
      expect(scheme.status).toBe('pending_approval');
      expect(scheme.weeks.length).toBeGreaterThan(0);
      expect(scheme.weeks[0].Strand).toBe('1.0 Conservation of Resources');
      expect(scheme.weeks[0]['Sub-strand']).toBe('1.1 Conserving animal feed: Hay');
      expect(scheme.weeks[0]['Specific learning outcomes']).toBe('Keep the feed dry');
      expect(scheme.weeks[0].Reflection).toBe('');
    }
  });

  it('spreads a sub-strand over its lessons with different steps', () => {
    const schemes = generateSchemesForDesign({ tree, lessonsPerWeek: 4, weeksPerTerm: 10 });
    const steps = schemes[0].weeks.map(w => w.step);
    // 12 source lessons are split across three terms, not repeated per term.
    expect(steps.length).toBe(4);
    expect(schemes.reduce((n, s) => n + s.weeks.length, 0)).toBe(12);
    expect(new Set(steps).size).toBeGreaterThan(1);
  });

  it('splits the 120 Grade 9 lessons across three terms without adding lessons', () => {
    const design = {
      strands: [{
        number: '1.0', title: 'Conservation of Resources', page_no: 10,
        sub_strands: Array.from({ length: 10 }, (_, i) => ({
          number: `1.${i + 1}`, title: `Sub strand ${i + 1}`, page_no: 10 + i,
          recommended_lessons: [12, 11, 12, 14, 10, 14, 9, 12, 13, 13][i],
          outcomes: ['Keep the feed dry'], inquiry_questions: ['How?'], experiences: ['Practise']
        }))
      }]
    };
    const schemes = generateSchemesForDesign({ tree: design, lessonsPerWeek: 4, weeksPerTerm: 10 });
    expect(schemes).toHaveLength(3);
    expect(schemes.map(s => s.weeks.length)).toEqual([40, 40, 40]);
    expect(schemes.reduce((n, s) => n + s.weeks.length, 0)).toBe(120);
    expect(schemes.every(s => new Set(s.weeks.map(w => w.Week)).size <= 10)).toBe(true);
  });

  it('labels Appendix 2 items with their page and leaves missing source fields blank', () => {
    const scheme = generateSchemesForDesign({ tree, lessonsPerWeek: 4, weeksPerTerm: 10 })[0];
    expect(scheme.weeks[0]['Learning resources']).toContain('p.25');
    const noAppendix = generateSchemesForDesign({
      tree: { strands: [{ ...tree.strands[0], appendix_resources: null, appendix_assessments: null }] },
      lessonsPerWeek: 4, weeksPerTerm: 10
    })[0];
    expect(noAppendix.weeks[0]['Learning resources']).toBe('');
    expect(noAppendix.weeks[0]['Assessment methods']).toBe('');
  });

  it('reports shortfalls and refuses banned filler phrases', () => {
    const scheme = generateSchemesForDesign({ tree, lessonsPerWeek: 4, weeksPerTerm: 10 })[0];
    expect(shortfalls(scheme.weeks[0])).toEqual([]);
    expect(containsBannedPhrase('discuss the topic')).toBe(true);
    expect(BANNED_PHRASES).toContain('discuss the topic');
  });

  it('refuses to silently exceed the configured teaching capacity', () => {
    expect(() => generateSchemesForDesign({ tree, lessonsPerWeek: 1, weeksPerTerm: 1 }))
      .toThrow(/requires 4 lessons per term.*provide 1/);
  });
});
