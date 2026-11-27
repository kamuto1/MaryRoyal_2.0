'use strict';

/** Compatibility boundary for legacy callers. Curriculum help is deterministic
 * and database-backed; this module intentionally makes no model or network calls. */
const unavailable = async () => null;

module.exports = {
  isConfigured: () => false,
  extractCurriculum: unavailable,
  draftActivities: unavailable,
  draftLessonPlan: unavailable,
  draftPilotReport: unavailable
};
