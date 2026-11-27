import { describe, it, expect } from 'vitest';
import {
  buildAssistantContext, recommendSubStrand, buildDraft, ASSISTANT_CONTEXT_KEYS, DAILY_PLAN_LIMIT
} from '../../src/lib/kicd-assistant.js';
import {
  buildLessonPlanContent, contentSections, splitTiming
} from '../../src/lib/lesson-plan-builder.js';

describe('KICD assistant privacy and rules', () => {
  it('uses only curriculum context fields in deterministic drafts', () => {
    const payload = buildAssistantContext({
      grade: 4,
      subject: 'Agriculture and Nutrition',
      subStrand: 'Soil Conservation',
      approvedText: 'Prepare compost manure for farming',
      durationMinutes: 40,
      focus: 'Learners struggle with slopes',
      fullName: 'Brian Ouma',
      admissionNo: 'L0016',
      healthNotes: 'asthma',
      specialNeeds: 'needs large print',
      guardianPhone: '0712345678',
      feeBalance: 15000,
      messageBody: 'private diary message',
      teacherNotes: 'private teacher note'
    });
    const json = JSON.stringify(payload);
    expect(Object.keys(payload).sort()).toEqual([...ASSISTANT_CONTEXT_KEYS].sort());
    expect(Object.keys(payload).sort()).toEqual(
      ['approvedText', 'durationMinutes', 'focus', 'grade', 'subject', 'subStrand'].sort()
    );
    for (const forbidden of ['Brian Ouma', 'L0016', 'asthma', 'large print', '0712345678', '15000', 'private diary', 'private teacher note']) {
      expect(json).not.toContain(forbidden);
    }
  });

  it('records a 20-per-day default limit', () => {
    expect(DAILY_PLAN_LIMIT).toBe(20);
  });

  it('recommends an uncovered sub-strand and explains why', () => {
    const subStrands = [
      { id: 'a', item_text: 'Soil Conservation' },
      { id: 'b', item_text: 'Water Conservation' }
    ];
    const result = recommendSubStrand({
      subStrands,
      schemeWeeks: [{ sub_strand_id: 'b', week_number: 3 }],
      coverage: [{ sub_strand_id: 'a' }],
      classRatings: { b: 'AE1' },
      learnerRating: { b: 'BE1' }
    });
    expect(result.id).toBe('b');
    expect(result.reason).toContain('not yet covered');
    expect(result.reason).toContain('week 3');
    expect(result.reason).toContain('AE1');
    expect(result.reason).toContain('BE1');
  });

  it('adds differentiation for Approaching/Not yet and an extension for Exceeds', () => {
    const base = {
      subStrand: { item_text: 'Balanced Diet' },
      outcomes: [{ item_text: 'Select food from different food-groups', approved: true }],
      chunks: [{ page_no: 17, source_text: 'Select food from different food-groups to make a balanced diet' }],
      classSize: 24
    };
    const support = buildDraft({ ...base, learnerRating: 'AE2' });
    expect(support.activities.join(' ')).toContain('Differentiated activity');
    const extension = buildDraft({ ...base, learnerRating: 'EE1' });
    expect(extension.activities.join(' ')).toContain('Extension');
    expect(extension.page_references).toContain('KICD page 17');
    expect(extension.assessment).toContain('Select food from different food-groups');
  });

  it('rejects drafts that contain unapproved outcomes', () => {
    expect(() => buildDraft({
      subStrand: { item_text: 'Soil Conservation' },
      outcomes: [{ item_text: 'Invented outcome', approved: false }],
      chunks: []
    })).toThrow(/not approved/);
  });

  it('labels fallback drafts as templates and reports insufficient text', () => {
    const draft = buildDraft({
      subStrand: { item_text: 'Soil Conservation' },
      outcomes: [{ item_text: 'Prepare compost manure', approved: true }],
      chunks: [],
      sourceLabel: 'template'
    });
    expect(draft.source_label).toBe('template');
    expect(draft.insufficientText).toBe(true);
    expect(draft.page_references).toContain('No page reference');
  });
});

describe('Structured lesson-plan content (print and .docx share this)', () => {
  const input = {
    grade: 4,
    subjectName: 'Agriculture and Nutrition',
    className: 'Grade 4',
    strandTitle: 'Crop Production',
    subStrandTitle: 'Soil Conservation',
    subStrandPage: 17,
    outcomes: [
      { item_text: 'Prepare compost manure for farming', source_page: 17, approved: true },
      { item_text: 'Explain soil erosion on sloping land', source_page: 18, approved: true }
    ],
    inquiryItems: [{ item_text: 'How can we conserve soil on a sloping farm?', source_page: 17 }],
    assessmentItems: [{ item_text: 'Prepare a simple soil conservation strip', source_page: 18 }],
    chunks: [{ page_no: 17, source_text: 'Prepare compost manure for farming' }],
    planDate: '2026-11-23',
    durationMinutes: 40,
    teacherName: 'Alice Njeri',
    sourceLabel: 'template'
  };

  it('copies outcomes verbatim, adds >=3 objectives and labels a template', () => {
    const content = buildLessonPlanContent(input);
    expect(content.outcomes).toEqual(['Prepare compost manure for farming', 'Explain soil erosion on sloping land']);
    expect(content.objectives.length).toBeGreaterThanOrEqual(3);
    expect(content.objectives.slice(0, 2)).toEqual(content.outcomes);
    expect(content.sourceDisplay).toBe('Approved curriculum template');
    expect(content.header.teacher).toBe('Alice Njeri');
    expect(content.header.durationMinutes).toBe(40);
  });

  it('splits introduction, main and closing so timings sum to the duration', () => {
    for (const duration of [30, 40, 60, 80]) {
      const { intro, main, closing } = splitTiming(duration);
      expect(intro + main + closing).toBe(duration);
    }
    const content = buildLessonPlanContent(input);
    const t = content.activities.timing;
    expect(t.intro + t.main + t.closing).toBe(40);
    expect(content.activities.full).toContain('Introduction (');
    expect(content.activities.full).toContain('Main activities (');
    expect(content.activities.full).toContain('Closing (');
  });

  it('includes inquiry questions, suggested assessment, >=3 resources and meets checks', () => {
    const content = buildLessonPlanContent(input);
    expect(content.keyInquiryQuestions).toContain('How can we conserve soil on a sloping farm?');
    expect(content.suggestedAssessment).toContain('Prepare a simple soil conservation strip');
    expect(content.resources.length).toBeGreaterThanOrEqual(3);
    expect(content.assessment.meetsChecks.length).toBeGreaterThanOrEqual(3);
    expect(content.assessment.full).toContain('Assessment question:');
    expect(content.assessment.full).toContain('Meets expectations');
  });

  it('gives a page reference for each part and exposes printable sections', () => {
    const content = buildLessonPlanContent(input);
    for (const key of ['outcomes', 'inquiryQuestions', 'suggestedAssessment', 'activities', 'resources', 'assessment']) {
      expect(content.pageReferences[key]).toContain('KICD');
    }
    const sections = contentSections(content);
    const headings = sections.map(s => s.heading).join(' | ');
    expect(headings).toContain('Specific Learning Outcomes');
    expect(headings).toContain('Key Inquiry Questions');
    expect(headings).toContain('Suggested Assessment');
    expect(headings).toContain('Learning Experiences');
    expect(headings).toContain('Learning Resources');
    expect(headings).toContain('Assessment Question');
    expect(headings).toContain('KICD Page References');
  });

  it('still rejects an unapproved outcome in the structured builder', () => {
    expect(() => buildLessonPlanContent({
      ...input,
      outcomes: [{ item_text: 'Invented outcome', approved: false }]
    })).toThrow(/not in the approved KICD tree/);
  });
});
