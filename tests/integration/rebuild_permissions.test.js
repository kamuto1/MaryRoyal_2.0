import { authenticateTestUser } from './auth-helper.js';
/** Step 11: full 11-role permission matrix for the rebuilt curriculum area. */
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../../src/server';

const ROLES = [
  'teacher', 'headteacher', 'director', 'deputy', 'seniorteacher',
  'secretary', 'accountant', 'staff', 'dev', 'learner', 'parent'
];

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

const ROUTES = [
  { path: '/curriculum/archive', allowed: ['director'] },
  { path: '/lesson-plans/from-scheme', allowed: ['teacher', 'seniorteacher', 'headteacher', 'director', 'dev'], redirect: '/curriculum/assistant' },
  { path: '/lesson-plans/records', allowed: ['teacher', 'seniorteacher', 'headteacher', 'dev', 'deputy', 'director'] },
  { path: '/curriculum/progress', allowed: ['teacher', 'seniorteacher', 'headteacher', 'deputy', 'director', 'dev'] }
];

describe('Rebuilt curriculum permission matrix', () => {
  for (const username of ROLES) {
    it(`${username}: new routes obey the role matrix`, async () => {
      const agent = await loginAs(username);
      for (const route of ROUTES) {
        const res = await agent.get(route.path);
        if (route.redirect) {
          expect(res.status, `${username} ${route.path}`).toBe(route.allowed.includes(username) ? 302 : 403);
          if (route.allowed.includes(username)) expect(res.headers.location).toBe(route.redirect);
          continue;
        }
        expect(res.status, `${username} ${route.path}`).toBe(route.allowed.includes(username) ? 200 : 403);
      }
    });
  }
});
