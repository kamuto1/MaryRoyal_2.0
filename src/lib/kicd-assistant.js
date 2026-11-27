/**
 * KICD lesson assistant.
 *
 * Deterministic, database-backed curriculum assistance.
 * Content comes only from approved KICD text and approved curriculum outcomes.
 */

// Assistant context allow-list; no learner or unrelated school data enters drafts.
const ASSISTANT_CONTEXT_KEYS = ['grade', 'subject', 'subStrand', 'approvedText', 'durationMinutes', 'focus'];

// Server-enforced default: one teacher may create at most 20 lesson plans per day.
const DAILY_PLAN_LIMIT = 20;

/** Build a small, deterministic context object from curriculum fields only. */
function buildAssistantContext(input) {
  const payload = {};
  for (const key of ASSISTANT_CONTEXT_KEYS) {
    if (input && input[key] !== undefined && input[key] !== null) payload[key] = input[key];
  }
  return payload;
}

/** Ratings use the four formative levels: EE, ME, AE, BE. */
function ratingWeight(rating) {
  const value = String(rating || '').toLowerCase();
  if (value.startsWith('ae') || value.startsWith('be') || /not yet/.test(value)) return 3;
  if (value.startsWith('me')) return 2;
  if (value.startsWith('ee')) return 1;
  return 0;
}

/**
 * Rule-based recommendation. `subStrands` must already be filtered to approved
 * items in scheme order. No learner names or other fields are read.
 */
function recommendSubStrand({ subStrands = [], schemeWeeks = [], coverage = [], classRatings = {}, learnerRating = null } = {}) {
  if (!subStrands.length) return null;
  const covered = new Set(coverage.map(c => String(c.sub_strand_id || c.id)));
  const weekBySubStrand = new Map(
    schemeWeeks.filter(w => w.sub_strand_id).map(w => [String(w.sub_strand_id), w.week_number || 999])
  );

  const scored = subStrands.map((item, index) => {
    const id = String(item.id);
    const week = weekBySubStrand.get(id) ?? 999;
    const isCovered = covered.has(id);
    const classScore = ratingWeight(classRatings[id]);
    const learnerScore = learnerRating ? ratingWeight(learnerRating[id]) : 0;
    return {
      item,
      score: (isCovered ? -6 : 0) + classScore * 2 + learnerScore * 2 + (week < 999 ? 0 : -1) + (100 - index) / 100
    };
  }).sort((a, b) => b.score - a.score);

  const best = scored[0];
  const reasons = [];
  if (covered.has(String(best.item.id))) {
    reasons.push('already covered for this class, so revisit it');
  } else {
    reasons.push('not yet covered for this class');
  }
  const week = weekBySubStrand.get(String(best.item.id));
  if (week && week < 999) reasons.push(`scheduled for week ${week} of the approved scheme`);
  if (ratingWeight(classRatings[best.item.id])) {
    reasons.push(`the class was last rated ${classRatings[best.item.id]}`);
  }
  if (learnerRating && ratingWeight(learnerRating[best.item.id])) {
    reasons.push(`the selected learner was last rated ${learnerRating[best.item.id]}`);
  }
  return { id: best.item.id, item: best.item, reason: reasons.join('; ') + '.' };
}

/**
 * Build a draft from approved outcomes and exact KICD text.
 * Throws if any supplied outcome is not an approved outcome.
 */
function buildDraft({ subStrand, outcomes = [], chunks = [], learnerRating = '', classSize = 0, sourceLabel = 'template' }) {
  const unapproved = outcomes.filter(o => o.approved !== true);
  if (unapproved.length) {
    throw new Error('Draft contains an outcome that is not approved in the school curriculum.');
  }
  const pages = [...new Set(chunks.map(c => c.page_no).filter(Boolean))];
  const pageRefs = pages.length ? pages.map(p => `KICD page ${p}`).join(', ') : 'No page reference available';
  const objectives = outcomes.map(o => o.item_text || o.proposed_text || o.text).filter(Boolean);

  const learnerLevel = String(learnerRating || '').toLowerCase();
  const needsSupport = learnerLevel.startsWith('ae') || learnerLevel.startsWith('be') || /not yet/.test(learnerLevel);
  const exceeds = learnerLevel.startsWith('ee') || /exceed/.test(learnerLevel);

  const activities = [
    `Teacher-guided discussion of ${subStrand.item_text || subStrand.proposed_text}.`,
    `Learners work in groups of ${Math.max(2, Math.min(4, Math.ceil((classSize || 20) / 6)))} to practise the approved outcomes.`
  ];
  if (needsSupport) activities.push('Differentiated activity: use the worked example from the KICD text with teacher support, then repeat independently.');
  if (exceeds) activities.push('Extension: create a new example applying the same outcome and explain the reasoning to a peer.');

  return {
    source_label: sourceLabel,
    objectives,
    activities,
    resources: chunks.map(c => c.source_text).slice(0, 2),
    assessment: outcomes.length
      ? `Ask one question that requires the learner to demonstrate: ${objectives[0]}`
      : 'Ask one question based on the approved KICD text for this sub-strand.',
    page_references: pageRefs,
    recommendation_reason: null,
    insufficientText: chunks.length === 0
  };
}

module.exports = { ASSISTANT_CONTEXT_KEYS, DAILY_PLAN_LIMIT, buildAssistantContext, recommendSubStrand, buildDraft, ratingWeight };
