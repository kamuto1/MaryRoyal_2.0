import { describe, expect, it } from 'vitest';
import { authenticateTestUser } from './auth-helper.js';
import { authQueryOne } from '../../src/db/connection';

describe('Global school search', () => {
  it('returns staff suggestions to authorized staff and avoids shared caching', async () => {
    const director = await authenticateTestUser('director');
    const teacher = await authQueryOne(
      `SELECT id, full_name FROM profiles WHERE username = 'teacher'`
    );
    const response = await director.get('/api/global-search').query({ q: teacher.full_name });

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.body.results).toContainEqual(expect.objectContaining({
      category: 'Staff',
      label: teacher.full_name,
      href: `/staff/${teacher.id}`
    }));
  });

  it('does not expose staff or learner directory results to parent accounts', async () => {
    const parent = await authenticateTestUser('parent');
    const response = await parent.get('/api/global-search').query({ q: 'teacher' });

    expect(response.status).toBe(200);
    expect(response.body.results.every(result =>
      ['Course', 'Examination'].includes(result.category)
    )).toBe(true);
  });

  it('waits for a useful query length before searching', async () => {
    const director = await authenticateTestUser('director');
    const response = await director.get('/api/global-search').query({ q: 'a' });

    expect(response.status).toBe(200);
    expect(response.body.results).toEqual([]);
  });
});
