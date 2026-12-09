import { authenticateTestUser } from './auth-helper.js';
/** A named test account approves an imported curriculum scheme and is recorded as test. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import { authQuery, authQueryOne } from '../../src/db/connection';

const USERNAME = 'test_reviewer_approval';
const FILE_HASH = createHash('sha256').update(`test-account-approval-${Date.now()}`).digest('hex');
const created = [];

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

beforeAll(async () => {
  // Remove leftovers from an interrupted earlier run of this same fixture.
  await authQuery(`DELETE FROM curriculum_approvals
    WHERE grade=9 AND LOWER(subject)=LOWER('Test Approval Design')`);
  const old = await authQueryOne(`SELECT id FROM profiles WHERE username=$1`, [USERNAME]);
  if (old) {
    await authQuery(`DELETE FROM audit_log WHERE actor_id=$1`, [old.id]);
  }
  const oldSources = await authQuery(
    `SELECT id FROM curriculum_sources WHERE subject IN ('Test Approval Design','Human Approval Design')`
  );
  const oldSourceIds = oldSources.rows.map(row => row.id);
  if (oldSourceIds.length) {
    await authQuery(`DELETE FROM curriculum_candidates WHERE source_id IN
      (SELECT id FROM curriculum_sources WHERE subject IN ('Test Approval Design','Human Approval Design'))`);
    await authQuery(`DELETE FROM curriculum_lessons WHERE scheme_id IN
      (SELECT id FROM curriculum_schemes WHERE source_id = ANY($1::uuid[]))`, [oldSourceIds]);
    await authQuery(`DELETE FROM curriculum_schemes WHERE source_id = ANY($1::uuid[])`, [oldSourceIds]);
    await authQuery(`DELETE FROM curriculum_sources WHERE id = ANY($1::uuid[])`, [oldSourceIds]);
  }
  if (old) {
    await authQuery(`DELETE FROM profiles WHERE id=$1`, [old.id]);
  }
  const id = (await authQueryOne(
    `INSERT INTO profiles (username, full_name, role, password_hash, must_change_password)
     VALUES ($1,'Test Reviewer','head_teacher', crypt('password', gen_salt('bf')), FALSE)
     RETURNING id`, [USERNAME]
  )).id;
  created.push({ table: 'profiles', id });
  const uploader = await authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`);
  const sourceId = (await authQueryOne(
    `INSERT INTO curriculum_sources
       (grade, subject, pdf_path, uploaded_by, status, file_hash, term, year, source_type,
        processing_status, processing_progress, needs_review, structural_checks)
     VALUES (9,'Test Approval Design','/uploads/test-approval.pdf',$1,'pending',
             $2,1,2026,'school_scheme','completed',100,TRUE,$3)
     RETURNING id`, [uploader.id, FILE_HASH, JSON.stringify([
      { name: 'outcome_count', status: 'fail', reason: 'outcome_count: expected 33, found 30' }
    ])]
  )).id;
  created.push({ table: 'curriculum_sources', id: sourceId });
  const schemeId = (await authQueryOne(
    `INSERT INTO curriculum_schemes
       (source_id, grade, subject, year, title, file_name, file_hash, version, status, uploaded_by)
     VALUES ($1,9,'Test Approval Design',2026,'Test Approval Design','test-approval.csv',$2,1,
             'pending_approval',$3) RETURNING id`,
    [sourceId, FILE_HASH, uploader.id]
  )).id;
  created.push({ table: 'curriculum_schemes', id: schemeId });
});

afterAll(async () => {
  const testUser = await authQueryOne(`SELECT id FROM profiles WHERE username=$1`, [USERNAME]);
  if (testUser) await authQuery(`DELETE FROM audit_log WHERE actor_id=$1`, [testUser.id]);
  await authQuery(`DELETE FROM curriculum_approvals
    WHERE grade=9 AND LOWER(subject)=LOWER('Test Approval Design')`);
  for (const row of created.slice().reverse()) {
    await authQuery(`DELETE FROM ${row.table} WHERE id=$1`, [row.id]);
  }
});

describe('Test-account approval of imported curriculum', () => {
  it('shows the pending scheme and its approval action on the review screen', async () => {
    const reviewer = await loginAs(USERNAME);
    const sourceId = created.find(r => r.table === 'curriculum_sources').id;
    const page = await reviewer.get(`/curriculum/${sourceId}/review`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Test Approval Design');
    expect(page.text).toContain('No lesson entries were imported.');
    expect(page.text).toContain('Approve curriculum');
  });

  it('records approval by the test account as approval_origin=test', async () => {
    const reviewer = await loginAs(USERNAME);
    const sourceId = created.find(r => r.table === 'curriculum_sources').id;
    const res = await reviewer.post(`/curriculum/${sourceId}/approve-source`);
    expect(res.status).toBe(302);
    const source = await authQueryOne(
      `SELECT status, approved_by, approved_at, approval_origin FROM curriculum_sources WHERE id=$1`, [sourceId]
    );
    expect(source.status).toBe('approved');
    expect(source.approved_at).not.toBeNull();
    expect(source.approval_origin).toBe('test');
    const user = await authQueryOne(`SELECT id FROM profiles WHERE username=$1`, [USERNAME]);
    expect(source.approved_by).toBe(user.id);
    expect(await authQueryOne(
      `SELECT status FROM curriculum_schemes WHERE source_id=$1`, [sourceId]
    )).toMatchObject({ status: 'active' });
  });

  it('records a human reviewer as approval_origin=human', async () => {
    const uploader = await authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`);
    const sourceId = (await authQueryOne(
      `INSERT INTO curriculum_sources
         (grade, subject, pdf_path, uploaded_by, status, file_hash, source_type, processing_status)
       VALUES (9,'Human Approval Design','/uploads/human-approval.pdf',$1,'pending','test-hash-human',
               'school_design','completed') RETURNING id`, [uploader.id]
    )).id;
    created.push({ table: 'curriculum_sources', id: sourceId });
    const head = await loginAs('headteacher');
    const res = await head.post(`/curriculum/${sourceId}/approve-source`);
    expect(res.status).toBe(302);
    const source = await authQueryOne(`SELECT approval_origin FROM curriculum_sources WHERE id=$1`, [sourceId]);
    expect(source.approval_origin).toBe('human');
  });
});
