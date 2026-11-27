import { describe, it, expect } from 'vitest';
import kicdExtractor from '../../src/lib/kicd-extractor.js';
const { extractKicdCandidates, cleanLine } = kicdExtractor;

describe('KICD PDF candidate extraction', () => {
  it('keeps strand, sub-strand and wrapped outcome wording from the source page', () => {
    const candidates = extractKicdCandidates([{
      num: 10,
      text: [
        '2',
        '1.0: CONSERVATION OF RESOURCES',
        '1.1 Soil',
        'Conservation',
        '(7 lessons)',
        'By the end of the sub',
        'strand, the learner should be able to:',
        'a) Identify suitable',
        'materials for making compost',
        'manure',
        'b) Prepare compost manure for farming',
        'Learners are guided to:',
        '• Discuss suitable materials',
      ].join('\n')
    }]);

    expect(candidates.map(candidate => [candidate.proposed_type, candidate.proposed_text])).toEqual([
      ['strand', 'CONSERVATION OF RESOURCES'],
      ['sub_strand', 'Soil Conservation'],
      ['outcome', 'Identify suitable materials for making compost manure'],
      ['outcome', 'Prepare compost manure for farming'],
    ]);
    expect(candidates.map(candidate => candidate.proposed_parent_text)).toEqual([
      null,
      'CONSERVATION OF RESOURCES',
      'Soil Conservation',
      'Soil Conservation',
    ]);
    expect(candidates.every(candidate => cleanLine(candidate.source_text).includes(candidate.proposed_text))).toBe(true);
    expect(candidates.every(candidate => candidate.page_no === 10)).toBe(true);
  });

  it('carries hierarchy across PDF pages when strand headings are not repeated', () => {
    const candidates = extractKicdCandidates([
      { num: 10, text: '1.0: CONSERVATION OF RESOURCES\n1.1 Soil Conservation (7 lessons)\nBy the end of the sub strand the learner should be able to:\na) Identify suitable materials\nLearners are guided to:' },
      { num: 11, text: '1.0 Conservation of Resources\n1.2 Water Conservation (7 lessons)\nBy the end of the sub strand the learner should be able to:\na) Describe drip irrigation\nLearners are guided to:' }
    ]);
    expect(candidates.map(candidate => candidate.proposed_parent_text)).toEqual([
      null,
      'CONSERVATION OF RESOURCES',
      'Soil Conservation',
      'CONSERVATION OF RESOURCES',
      'Water Conservation'
    ]);
  });

  it('does not mistake numbered contents entries for sub-strands', () => {
    const candidates = extractKicdCandidates([{
      num: 3,
      text: 'TABLE OF CONTENTS\n2.0 FOOD PRODUCTION PROCESSES .... 7\n3.0 HYGIENE PRACTICES .... 13'
    }]);
    expect(candidates).toEqual([]);
  });

  it('returns no candidates for a page with no readable curriculum text', () => {
    expect(extractKicdCandidates([{ num: 1, text: '   ' }])).toEqual([]);
  });
});
