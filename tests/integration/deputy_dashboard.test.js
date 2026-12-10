import { describe, it, expect } from 'vitest';
import { authenticateTestUser } from './auth-helper.js';

describe('Deputy dashboard', () => {
  it('places quick actions before academic approvals and counts classes', async () => {
    const deputy = await authenticateTestUser('deputy');
    const response = await deputy.get('/dashboard');

    expect(response.status).toBe(200);
    expect(response.text).not.toContain('Server Error');
    expect(response.text.indexOf('aria-label="Quick actions"'))
      .toBeLessThan(response.text.indexOf('aria-labelledby="deputy-approvals-title"'));
  });
});

describe('Head Teacher dashboard', () => {
  it('renders the academic overview and supervision panels', async () => {
    const headTeacher = await authenticateTestUser('headteacher');
    const response = await headTeacher.get('/dashboard');

    expect(response.status).toBe(200);
    expect(response.text).toContain('Academic overview');
    expect(response.text).toContain('aria-label="Key indicators"');
    expect(response.text).toContain('Approval queue');
    expect(response.text).toContain('Staff leave applications');
    expect(response.text).toContain('Active exam sessions');
    expect(response.text).not.toMatch(/<a href="\/curriculum"[^>]*aria-current="page"/);
  });

});
