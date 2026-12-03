'use strict';

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'www.youtube-nocookie.com']);
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Accept only normal YouTube video URLs and return the opaque video id. */
function parseYoutubeVideoId(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !YOUTUBE_HOSTS.has(url.hostname.toLowerCase()) || url.username || url.password) {
    return null;
  }

  let id = null;
  if (url.hostname.toLowerCase().endsWith('youtu.be')) {
    id = url.pathname.split('/').filter(Boolean)[0] || null;
  } else if (url.pathname === '/watch') {
    id = url.searchParams.get('v');
  } else {
    const match = url.pathname.match(/^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})\/?$/);
    id = match?.[1] || null;
  }
  return id && VIDEO_ID.test(id) ? id : null;
}

function normalizeAnswer(value) {
  if (Array.isArray(value)) return value.map(normalizeAnswer).sort().join('\u001f');
  if (value && typeof value === 'object') {
    const stable = item => Array.isArray(item)
      ? item.map(stable)
      : item && typeof item === 'object'
        ? Object.fromEntries(Object.keys(item).sort().map(key => [key, stable(item[key])]))
        : item;
    return JSON.stringify(stable(value)).normalize('NFKC').replace(/\s+/g, ' ').toLocaleLowerCase('en');
  }
  return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');
}

/**
 * Grade an assignment only when every item has an explicit, exact accepted
 * answer. Any written/open-response item routes the whole attempt to a teacher.
 */
function gradeObjectiveQuestions(questions, answers) {
  if (!Array.isArray(questions) || questions.length === 0) {
    return { gradable: false, score: null, maxMarks: 0 };
  }
  let score = 0;
  let maxMarks = 0;
  let answered = 0;

  for (const question of questions) {
    const accepted = question.accepted_answers;
    const marks = Number(question.marks);
    if (!['multiple_choice', 'true_false', 'short_answer', 'fill_blank', 'multiple_response', 'matching'].includes(question.question_type)
        || !Array.isArray(accepted) || !accepted.some(item => String(item).trim())
        || !Number.isFinite(marks) || marks <= 0) {
      return { gradable: false, score: null, maxMarks: null };
    }
    maxMarks += marks;
    const submitted = normalizeAnswer(answers?.[question.id]);
    if (!submitted) continue;
    answered += 1;
    if (accepted.some(item => normalizeAnswer(item) === submitted)) score += marks;
  }

  return {
    gradable: true,
    score: Math.round(score * 100) / 100,
    maxMarks: Math.round(maxMarks * 100) / 100,
    answered,
    complete: answered === questions.length
  };
}

module.exports = { gradeObjectiveQuestions, normalizeAnswer, parseYoutubeVideoId };
