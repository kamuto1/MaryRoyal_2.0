import { authenticateTestUser } from './auth-helper.js';
/** DEC-058: old curriculum records are archived, not deleted. */
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

let archivedSchemeId;

beforeAll(async () => {
  const [teacher, assignment] = await Promise.all([
    authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`),
    authQueryOne(`SELECT cs.class_id, cs.subject_id, c.grade FROM class_subjects cs JOIN classes c ON c.id=cs.class_id ORDER BY cs.created_at LIMIT 1`)
  ]);
  archivedSchemeId = (await authQueryOne(
    `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status, archived, archived_at, archived_reason)
     VALUES ($1,$2,$3,$4,1,2099,'draft',TRUE,NOW(),'Archive test fixture') RETURNING id`,
    [teacher.id, assignment.subject_id, assignment.class_id, assignment.grade]
  )).id;
});

afterAll(async () => {
  if (archivedSchemeId) await authQuery(`DELETE FROM schemes WHERE id=$1`, [archivedSchemeId]);
});

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

describe('Curriculum archive', () => {
  it('has archived status, time and reason columns on every curriculum table', async () => {
    for (const table of ['curriculum_sources', 'curriculum_items', 'schemes', 'scheme_weeks', 'lesson_plans', 'coverage_entries']) {
      const cols = (await authQuery(`SELECT column_name FROM information_schema.columns WHERE table_name=$1`, [table])).rows.map(r => r.column_name);
      expect(cols, `${table} needs archived columns`).toEqual(expect.arrayContaining(['archived', 'archived_at', 'archived_reason']));
    }
  });

  it('archived rows carry a reason and a date', async () => {
    for (const table of ['curriculum_sources', 'curriculum_items', 'schemes', 'scheme_weeks']) {
      const bad = await authQueryOne(`SELECT id FROM ${table} WHERE archived=TRUE AND (archived_at IS NULL OR archived_reason IS NULL) LIMIT 1`);
      expect(bad, `${table} archived rows must have date and reason`).toBeNull();
    }
  });

  it('hides archived rows from teachers but shows counts to the Director', async () => {
    const teacher = await loginAs('teacher');
    const items = await teacher.get('/curriculum/items');
    expect(items.status).toBe(200);
    expect(items.text).not.toContain('data-archived="true"');
    const denied = await teacher.get('/curriculum/archive');
    expect(denied.status).toBe(403);

    const director = await loginAs('director');
    const audit = await director.get('/curriculum/archive');
    expect(audit.status).toBe(200);
    expect(audit.text).toContain('Archived Curriculum');
    expect(audit.text).toMatch(/curriculum_items/);
  });

  it('cannot start a lesson plan from an archived scheme', async () => {
    const archived = await authQueryOne(`SELECT id FROM schemes WHERE archived=TRUE LIMIT 1`);
    expect(archived).not.toBeNull();
    const teacher = await loginAs('teacher');
    const res = await teacher.get(`/lesson-plans/new?scheme_id=${archived.id}`);
    expect([403, 404]).toContain(res.status);
  });
});
