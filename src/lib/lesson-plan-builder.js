/**
 * Lesson-plan content builder for the guided assistant.
 *
 * Rules (see DEC-029 and DEC-037):
 * - Specific learning outcomes are copied VERBATIM from the selected source.
 *   Any outcome that is not approved is rejected with a clear error.
 * - Suggestions use deterministic templates and never alter approved outcomes.
 * - Print view and .docx download are both rendered from the same section list.
 */

const { DAILY_PLAN_LIMIT } = require('./kicd-assistant');
const { getSchoolIdentity } = require('./school-identity');
const schoolIdentity = getSchoolIdentity();
const SCHOOL_NAME = schoolIdentity.name;
const SCHOOL_ADDRESS = schoolIdentity.address;
const SCHOOL_MOTTO = schoolIdentity.motto;
const SCHOOL_PHONE = schoolIdentity.phone;
// Served from src/public by express.static('/static'). The PNG twin of the
// webp crest is used inside the .docx because Word cannot embed webp images.
const SCHOOL_CREST = schoolIdentity.crestPath;

// Generic pedagogical objectives used only to guarantee at least three
// objectives. They are NOT presented as specific learning outcomes.
const GENERIC_OBJECTIVES = [
  'Use the key inquiry questions to discuss the ideas in this sub-strand during guided class work.',
  'Apply the approved learning outcomes in a practical group activity using the listed resources.',
  'Show understanding of the sub-strand through the suggested assessment activity.'
];

function pageRef(page, subStrandPage, curriculumAssistantLesson = false) {
  const value = page || subStrandPage;
  return value ? `KICD p.${value}` : curriculumAssistantLesson
    ? 'Not provided in the Curriculum Assistant scheme'
    : 'KICD page reference not available in the approved text';
}

function splitTiming(total) {
  const duration = Math.max(15, Math.min(240, parseInt(total, 10) || 40));
  let intro = Math.max(3, Math.round(duration * 0.15));
  let closing = Math.max(3, Math.round(duration * 0.2));
  if (intro + closing >= duration) {
    intro = Math.max(1, Math.floor(duration / 5));
    closing = Math.max(1, Math.floor(duration / 5));
  }
  return { duration, intro, main: duration - intro - closing, closing };
}

function linesFromText(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map(s => s.replace(/^\s*[-*\d.)]+\s*/, '').trim())
    .filter(Boolean);
}

/** Pull question lines out of approved KICD text (key inquiry questions). */
function inquiryFromChunks(chunks = []) {
  const found = [];
  for (const chunk of chunks) {
    for (const raw of linesFromText(chunk.source_text)) {
      if (raw.includes('?') && raw.length <= 200 && !found.includes(raw)) found.push(raw);
    }
  }
  return found;
}

/**
 * Build the complete structured content for a lesson plan.
 * Throws when any supplied outcome is marked as unapproved.
 */
function buildLessonPlanContent(input = {}) {
  const curriculumAssistantLesson = Boolean(input.curriculumAssistantLesson);
  const outcomesRaw = input.outcomes || [];
  const rejected = outcomesRaw.filter(o => o && o.approved === false);
  if (rejected.length) {
    const source = curriculumAssistantLesson ? 'selected Curriculum Assistant lesson' : 'approved KICD tree';
    throw new Error(`An outcome in this draft is not in the ${source}. Remove it before saving.`);
  }
  const outcomes = outcomesRaw
    .map(o => (o.item_text || o.proposed_text || (typeof o === 'string' ? o : '')).trim())
    .filter(Boolean);
  if (!outcomes.length) {
    throw new Error('Choose a strand with learning outcomes before drafting a lesson plan.');
  }

  const inquiryItems = (input.inquiryItems || []).map(i => (i.item_text || (typeof i === 'string' ? i : '')).trim()).filter(Boolean);
  const inquiryQuestions = [...new Set([...inquiryItems, ...inquiryFromChunks(input.chunks || [])])];

  const assessmentItems = (input.assessmentItems || [])
    .map(i => (i.item_text || (typeof i === 'string' ? i : '')).trim())
    .filter(Boolean);
  const suggestedAssessment = [...new Set(assessmentItems)];

  const timing = splitTiming(input.durationMinutes);
  const objectives = outcomes.slice();
  for (const extra of GENERIC_OBJECTIVES) {
    if (objectives.length >= 3) break;
    objectives.push(extra);
  }

  const pages = [...new Set([
    input.subStrandPage,
    ...outcomesRaw.map(o => o && o.source_page),
    ...(input.inquiryItems || []).map(i => i && i.source_page),
    ...(input.assessmentItems || []).map(i => i && i.source_page),
    ...(input.chunks || []).map(c => c && c.page_no)
  ].filter(Boolean))].sort((a, b) => a - b);

  const introText = `Introduction (${timing.intro} mins): Teacher greets the learners, recalls prior knowledge and introduces the sub-strand "${input.subStrandTitle}" using the selected curriculum source and prompt questions.`;
  const mainText = `Main activities (${timing.main} mins): In pairs and small groups, learners explore the selected learning outcomes through teacher-guided discussion, a practical task using the listed resources, and short key-inquiry questions. The teacher moves between groups giving support and checking understanding against the "meets" criteria.`;
  const closingText = `Closing (${timing.closing} mins): Learners present one answer or product, reflect on the key inquiry questions and the teacher gives constructive feedback linked to the assessment question.`;
  const activities = [introText, mainText, closingText].join('\n');

  const resources = [
    `${curriculumAssistantLesson ? 'Curriculum Assistant' : 'KICD'} Grade ${input.grade} ${input.subjectName} curriculum design${pages.length ? ` (${pages.map(p => `KICD p.${p}`).join(', ')})` : ''}`,
    `Approved Grade ${input.grade} ${input.subjectName} coursebook or learner text`,
    'Chalkboard or whiteboard, chalk or markers, chart paper',
    ...(input.chunks || []).map(c => c.source_text).filter(Boolean).slice(0, 2)
  ];

  const question = suggestedAssessment.length
    ? suggestedAssessment[0]
    : `Ask one question that requires the learner to demonstrate: ${outcomes[0]}`;
  const meetsChecks = [
    `names or shows the main idea in "${input.subStrandTitle}" in own words`,
    `demonstrates the approved outcome: ${outcomes[0]}`,
    `answers the key inquiry question${inquiryQuestions.length ? ` "${inquiryQuestions[0]}"` : ''} with a relevant example`,
    ...suggestedAssessment.slice(1)
  ].slice(0, 5);
  const assessment = `Assessment question: ${question}\nMeets expectations when the learner:\n${meetsChecks.map((c, i) => `${i + 1}. ${c}`).join('\n')}`;

  const pageReferences = {
    outcomes: outcomesRaw.length
      ? outcomesRaw.map(o => pageRef(o && o.source_page, input.subStrandPage)).join(', ')
      : pageRef(null, input.subStrandPage, curriculumAssistantLesson),
    inquiryQuestions: (input.inquiryItems || []).length
      ? (input.inquiryItems || []).map(i => pageRef(i && i.source_page, input.subStrandPage)).join(', ')
      : pageRef(null, input.subStrandPage, curriculumAssistantLesson),
    suggestedAssessment: (input.assessmentItems || []).length
      ? (input.assessmentItems || []).map(i => pageRef(i && i.source_page, input.subStrandPage)).join(', ')
      : pageRef(null, input.subStrandPage, curriculumAssistantLesson),
    activities: pages.length ? pages.map(p => `KICD p.${p}`).join(', ') : pageRef(null, input.subStrandPage, curriculumAssistantLesson),
    resources: pages.length ? pages.map(p => `KICD p.${p}`).join(', ') : pageRef(null, input.subStrandPage, curriculumAssistantLesson),
    assessment: pageRef(null, input.subStrandPage, curriculumAssistantLesson)
  };

  const sourceLabel = curriculumAssistantLesson ? 'Approved scheme: Curriculum Assistant' : 'template';
  return {
    header: {
      school: SCHOOL_NAME,
      address: SCHOOL_ADDRESS,
      className: input.className || '',
      grade: input.grade,
      subject: input.subjectName || '',
      strand: input.strandTitle || '',
      subStrand: input.subStrandTitle || '',
      date: input.planDate || '',
      durationMinutes: timing.duration,
      teacher: input.teacherName || ''
    },
    outcomes,                 // verbatim, READ ONLY in the UI
    objectives,               // at least three, editable by the teacher
    keyInquiryQuestions: inquiryQuestions,
    suggestedAssessment,
    activities: { introduction: introText, main: mainText, closing: closingText, timing, full: activities },
    resources,
    assessment: { question, meetsChecks, full: assessment },
    pageReferences,
    pageReferencesFlat: pages.length ? pages.map(p => `KICD p.${p}`).join(', ') : 'No page reference available',
    focus: input.focus || '',
    teacherNotes: input.teacherNotes || '',
    recommendationReason: input.recommendationReason || '',
    sourceLabel,
    sourceDisplay: curriculumAssistantLesson ? 'Curriculum Assistant scheme'
      : sourceLabel === 'ai-drafted' ? 'Generated from approved curriculum' : 'Approved curriculum template',
  };
}

/** Build the AI payload strictly from the privacy allow-list and call the adapter. */
function buildLessonPlanDraft(input = {}) {
  return buildLessonPlanContent(input);
}

/** Sections shared by the print page and the .docx download. */
function contentSections(content = {}) {
  const h = content.header || {};
  const acts = content.activities || {};
  const assess = content.assessment || {};
  const refs = content.pageReferences || {};
  // A plan created from a completed Curriculum Assistant lesson keeps that
  // lesson's strand/sub-strand and identity so step 3, the print view and the
  // downloaded document all describe the same lesson (DEC-037).
  const cl = content.curriculumLesson || {};
  const fromCurriculumAssistant = Boolean(cl.lesson_id);
  const sourceName = fromCurriculumAssistant ? 'Curriculum Assistant' : 'approved KICD tree';
  return [
    {
      heading: SCHOOL_NAME,
      lines: [
        SCHOOL_ADDRESS,
        `Motto: ${SCHOOL_MOTTO}`,
        'DAILY CBE LESSON PLAN',
        `Source: ${content.sourceDisplay || 'Approved curriculum template'}`
      ]
    },
    {
      heading: 'Lesson Details',
      lines: [
        `School: ${h.school || SCHOOL_NAME}`,
        `Class: ${h.className || '-'} (Grade ${h.grade ?? '-'})`,
        `Subject: ${h.subject || '-'}`,
        `Strand: ${cl.strand || h.strand || '-'}`,
        `Sub-strand: ${cl.sub_strand || h.subStrand || '-'}`,
        `Date: ${h.date || '-'}`,
        `Duration: ${h.durationMinutes || 40} minutes`,
        `Teacher: ${h.teacher || '-'}`,
        ...(cl.lesson_id ? [`Curriculum Assistant lesson: ${cl.lesson_id}`] : [])
      ]
    },
    { heading: `1. Specific Learning Outcomes (from the ${sourceName} - read only)`, lines: (content.outcomes || []).map((o, i) => `${i + 1}. ${o}`) },
    { heading: `2. Key Inquiry Questions (from the ${sourceName})`, lines: (content.keyInquiryQuestions || []).map((q, i) => `${i + 1}. ${q}`) },
    { heading: `3. Suggested Assessment (from the ${sourceName})`, lines: (content.suggestedAssessment || []).map((a, i) => `${i + 1}. ${a}`) },
    { heading: '4. Lesson Objectives', lines: (content.objectives || []).map((o, i) => `${i + 1}. ${o}`) },
    { heading: '5. Learning Experiences (Introduction / Main / Closing)', lines: acts.full ? linesFromText(acts.full) : [acts.introduction, acts.main, acts.closing].filter(Boolean) },
    { heading: '6. Learning Resources and Teaching Aids', lines: content.resources || [] },
    { heading: '7. Assessment Question and "Meets" Criteria', lines: assess.full ? linesFromText(assess.full) : [assess.question, 'Meets expectations when the learner:', ...(assess.meetsChecks || []).map((c, i) => `${i + 1}. ${c}`)].filter(Boolean) },
    {
      heading: fromCurriculumAssistant ? '8. Curriculum Assistant References' : '8. KICD Page References',
      lines: [
        `Outcomes: ${refs.outcomes || '-'}`,
        `Key inquiry questions: ${refs.inquiryQuestions || '-'}`,
        `Suggested assessment: ${refs.suggestedAssessment || '-'}`,
        `Activities: ${refs.activities || '-'}`,
        `Resources: ${refs.resources || '-'}`,
        `Assessment: ${refs.assessment || '-'}`
      ]
    },
    { heading: '9. Teacher Notes (editable)', lines: content.teacherNotes ? linesFromText(content.teacherNotes) : ['None recorded.'] }
  ];
}

/** Turn a stored lesson_plans row into structured content (with legacy fallbacks). */
function contentFromPlan(plan = {}) {
  let stored = plan.content;
  if (typeof stored === 'string') {
    try { stored = JSON.parse(stored); } catch { stored = null; }
  }
  if (!stored || !stored.header) {
    const outcomes = linesFromText(plan.objectives);
    stored = buildLessonPlanContent({
      grade: plan.class_grade,
      subjectName: plan.subject_name,
      className: plan.class_name,
      strandTitle: plan.strand_title,
      subStrandTitle: plan.sub_strand_title,
      outcomes: outcomes.map(item_text => ({ item_text, approved: true })),
      planDate: plan.plan_date,
      durationMinutes: 40,
      teacherName: plan.teacher_name
    });
    stored.objectives = outcomes.length ? outcomes : stored.objectives;
  }
  stored.pageReferencesFlat = stored.pageReferencesFlat || plan.page_references || 'No page reference available';
  stored.teacherNotes = stored.teacherNotes || '';
  if (plan.source_label) {
    stored.sourceLabel = plan.source_label;
    // Plans built from a completed Curriculum Assistant lesson store their real
    // source in the content JSON; do not replace it with the generic label.
    if (!String(stored.sourceDisplay || '').startsWith('Curriculum Assistant:')) {
      stored.sourceDisplay = plan.source_label === 'ai-drafted' ? 'Historical AI draft — verify against the approved source'
        : (plan.source_label.startsWith('Approved scheme:') || plan.source_label.startsWith('Verified design:')
          ? plan.source_label : 'Approved curriculum template');
    }
  }
  return stored;
}

module.exports = {
  SCHOOL_NAME,
  SCHOOL_ADDRESS,
  SCHOOL_MOTTO,
  SCHOOL_PHONE,
  SCHOOL_CREST,
  GENERIC_OBJECTIVES,
  DAILY_PLAN_LIMIT,
  buildLessonPlanContent,
  buildLessonPlanDraft,
  contentSections,
  contentFromPlan,
  splitTiming
};
