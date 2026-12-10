import { describe, expect, it } from 'vitest';
import { authenticateTestUser } from './auth-helper.js';

describe('E-learning hub', () => {
  it('shows role-appropriate learning areas from one landing page', async () => {
    const roleExpectations = [
      {
        username: 'teacher',
        links: ['/learning/courses/manage', '/learning/assignments', '/learning/live']
      },
      {
        username: 'learner',
        links: ['/learning/courses', '/learning/assignments', '/learning/live']
      },
      {
        username: 'headteacher',
        links: ['/learning/courses/manage', '/learning/live']
      },
      {
        username: 'parent',
        links: ['/learning/assignments']
      }
    ];

    for (const role of roleExpectations) {
      const user = await authenticateTestUser(role.username);
      const response = await user.get('/learning');
      expect(response.status, `${role.username}: ${response.text}`).toBe(200);
      expect(response.text).toContain('id="learning-hub-title">E-learning');
      for (const href of role.links) expect(response.text).toContain(`href="${href}"`);
      expect(response.text).toContain('class="learning-hub-card-summary"');
      expect(response.text).toContain('class="learning-dashboard-summary"');
      expect(response.text).toContain('learning-dashboard-card');
      expect(response.text).toContain('class="learning-nav"');
      expect(response.text).toContain('href="/learning"');
      expect(response.text).toContain('href="/privacy"');
    }

    const parent = await authenticateTestUser('parent');
    const parentHub = await parent.get('/learning');
    expect(parentHub.text).not.toContain('href="/learning/courses/manage"');
    expect(parentHub.text).not.toContain('href="/learning/live"');
  });
});
