import { describe, expect, it } from 'vitest';
const ai = require('../../src/lib/ai');

describe('Curriculum Assistant has no model or network dependency', () => {
  it('does not become configured from local or hosted AI environment variables', () => {
    const original = Object.fromEntries(['OPENAI_ENABLED', 'OPENAI_API_KEY', 'LOCAL_AI_ENABLED', 'LOCAL_AI_BASE_URL']
      .map(key => [key, process.env[key]]));
    try {
      process.env.OPENAI_ENABLED = 'true';
      process.env.OPENAI_API_KEY = 'test-only';
      process.env.LOCAL_AI_ENABLED = 'true';
      process.env.LOCAL_AI_BASE_URL = 'http://127.0.0.1:11434/v1';
      expect(ai.isConfigured()).toBe(false);
    } finally {
      for (const [key, value] of Object.entries(original)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('returns no model-generated curriculum content', async () => {
    expect(await ai.extractCurriculum('unverified source', 4, 'Science')).toBeNull();
    expect(await ai.draftActivities('approved outcomes', 'resources')).toBeNull();
    expect(await ai.draftLessonPlan({}, {}, '')).toBeNull();
  });
});
