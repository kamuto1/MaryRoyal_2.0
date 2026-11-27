import { authenticateTestUser } from './auth-helper.js';
/** DEC-049: every teaching role creates/submits schemes; verifiers never verify their own. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

const fx = {};
const createdIds = [];

beforeAll(async () => {
  fx.class = await authQueryOne(`SELECT id, grade FROM classes LIMIT 1`);
  fx.subject = await authQueryOne(`SELECT id FROM subjects LIMIT 1`);
  fx.ht = await authQueryOne(`SELECT id FROM profiles WHERE username='headteacher'`);
  fx.st = await authQueryOne(`SELECT id FROM profiles WHERE username='seniorteacher'`);
  fx.deputy = await authQueryOne(`SELECT id FROM profiles WHERE username='deputy'`);
  fx.teacher = await authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`);
});

afterAll(async () => {
  for (const id of createdIds) await authQuery(`DELETE FROM schemes WHERE id=$1`, [id]);
});

async function schemeFor(userId, status = 'submitted') {
  const row = await authQueryOne(
    `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status)
     VALUES ($1,$2,$3,$4,1,2026,$5) RETURNING id`,
    [userId, fx.subject.id, fx.class.id, fx.class.grade, status]
  );
  createdIds.push(row.id);
  return row;
}

describe('Scheme verification', () => {
  it('Head Teacher, Senior Teacher and Deputy can open the create form', async () => {
    for (const username of ['headteacher', 'seniorteacher', 'deputy']) {
      const agent = await loginAs(username);
      expect((await agent.get('/schemes/create')).status).toBe(200);
    }
  });

  it('a Head Teacher cannot verify their own scheme; a Senior Teacher can', async () => {
    const scheme = await schemeFor(fx.ht.id);
    const head = await loginAs('headteacher');
    expect((await head.post(`/schemes/${scheme.id}/approve`)).status).toBe(403);
    const senior = await loginAs('seniorteacher');
    expect((await senior.post(`/schemes/${scheme.id}/approve`)).status).toBe(302);
    const verified = await authQueryOne(`SELECT status, approved_by, approved_at FROM schemes WHERE id=$1`, [scheme.id]);
    expect(verified.status).toBe('approved');
    expect(verified.approved_by).toBe(fx.st.id);
    expect(verified.approved_at).toBeTruthy();
  });

  it('a Senior Teacher scheme is verified by the Deputy, never by the author', async () => {
    const scheme = await schemeFor(fx.st.id);
    const senior = await loginAs('seniorteacher');
    expect((await senior.post(`/schemes/${scheme.id}/approve`)).status).toBe(403);
    const deputy = await loginAs('deputy');
    expect((await deputy.post(`/schemes/${scheme.id}/approve`)).status).toBe(302);
    expect((await authQueryOne(`SELECT approved_by FROM schemes WHERE id=$1`, [scheme.id])).approved_by).toBe(fx.deputy.id);
  });

  it('a teacher cannot verify a scheme', async () => {
    const scheme = await schemeFor(fx.teacher.id);
    const teacher = await loginAs('teacher');
    expect((await teacher.post(`/schemes/${scheme.id}/approve`)).status).toBe(403);
  });
});
