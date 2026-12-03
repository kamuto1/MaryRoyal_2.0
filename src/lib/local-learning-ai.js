'use strict';

const MAX_OUTPUT = 12000;

function text(value, limit) {
  return String(value ?? '').trim().slice(0, limit);
}

function configuredEndpoint() {
  if (process.env.LOCAL_LEARNING_AI_ENABLED !== 'true') return null;
  const rawUrl = text(process.env.LOCAL_LEARNING_AI_URL, 500);
  const model = text(process.env.LOCAL_LEARNING_AI_MODEL, 120);
  if (!rawUrl || !model) return null;
  try {
    const url = new URL(rawUrl);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '::1'].includes(url.hostname)) return null;
    const basePath = url.pathname.replace(/\/+$/, '');
    url.pathname = /\/chat\/completions$/i.test(basePath)
      ? basePath
      : /\/v1$/i.test(basePath) ? `${basePath}/chat/completions` : `${basePath}/v1/chat/completions`;
    return { url, model, apiKey: text(process.env.LOCAL_LEARNING_AI_API_KEY, 500) };
  } catch (_error) { return null; }
}

/** Uses only approved curriculum text. No learner or parent data is accepted here. */
async function draftFromApprovedCurriculum({ grade, subject, strand, subStrand, outcome, assistantLesson }) {
  const config = configuredEndpoint();
  if (!config) return null;
  const curriculumContext = [
    `Grade: ${grade}`,
    `Learning area: ${text(subject, 120)}`,
    `Strand: ${text(strand, 500)}`,
    `Sub-strand: ${text(subStrand, 500)}`,
    `Approved learning outcome: ${text(outcome, 3000)}`,
    assistantLesson ? `Approved Curriculum Assistant lesson details:\n${text(assistantLesson, 7000)}` : ''
  ].filter(Boolean).join('\n');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const response = await fetch(config.url, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {})
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.2,
        max_tokens: 900,
        stream: false,
        messages: [
          { role: 'system', content: 'You help a Kenyan teacher make a short, age-appropriate free learning course. Use only the approved curriculum context provided. Do not add learning claims that conflict with it. Return only JSON with keys title, description, lesson_title, lesson_content. Keep title concise, description learner-friendly, and lesson content as plain text with a brief explanation, one activity, and one check for understanding. Never include personal data.' },
          { role: 'user', content: curriculumContext }
        ]
      })
    });
    if (!response.ok) return null;
    const result = await response.json();
    const content = result?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.length > MAX_OUTPUT) return null;
    let draft;
    try { draft = JSON.parse(content); }
    catch (_error) {
      const plain = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
      try { draft = JSON.parse(plain); } catch (_ignored) { return null; }
    }
    const title = text(draft.title, 180);
    const description = text(draft.description, 1500);
    const lessonTitle = text(draft.lesson_title, 180);
    const lessonContent = text(draft.lesson_content, 7000);
    if (!title || !description || !lessonTitle || !lessonContent) return null;
    return { title, description, lesson: { title: lessonTitle, content: lessonContent }, mode: 'local_ai' };
  } catch (_error) {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { draftFromApprovedCurriculum };
