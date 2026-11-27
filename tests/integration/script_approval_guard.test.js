import { authenticateTestUser } from './auth-helper.js';
/** Acceptance item 1: no script may approve curriculum, and teachers only see approved items. */
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

describe('Curriculum approval guard', () => {
  it('fails if any approved item was approved by a script', async () => {
    const bad = await authQueryOne(
      `SELECT id, item_text FROM curriculum_items
       WHERE approved_at IS NOT NULL AND approval_origin = 'script' LIMIT 1`
    );
    expect(bad, `script-approved item ${bad && bad.id} must not remain approved`).toBeNull();
  });

  it('does not show an unapproved item to a teacher', async () => {
    const marker = `Guard fixture ${Date.now()}`;
    const inserted = await authQueryOne(
      `INSERT INTO curriculum_items (grade, subject, item_type, item_text, source_text, approved_at, approved_by, approval_origin)
       VALUES (4, 'Agriculture and Nutrition', 'outcome', $1, $1, NULL, NULL, 'human')
       RETURNING id`, [marker]
    );
    try {
      const teacher = await loginAs('teacher');
      const res = await teacher.get('/curriculum/items?grade=4&subject=Agriculture%20and%20Nutrition');
      expect(res.status).toBe(200);
      expect(res.text).not.toContain(marker);
    } finally {
      await authQuery(`DELETE FROM curriculum_items WHERE id=$1`, [inserted.id]);
    }
  });

  it('allows only the upload roles to open curriculum upload (DEC-055)', async () => {
    for (const username of ['teacher', 'director', 'learner', 'parent']) {
      const agent = await loginAs(username);
      expect((await agent.get('/curriculum/upload')).status).toBe(403);
    }
    for (const username of ['dev', 'headteacher', 'deputy', 'seniorteacher']) {
      const agent = await loginAs(username);
      expect((await agent.get('/curriculum/upload')).status).toBe(200);
    }
  });
});
