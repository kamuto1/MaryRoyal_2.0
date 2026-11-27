import { authenticateTestUser } from './auth-helper.js';
/** Step 3: a named test account approves the design in the UI and is recorded as test. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

const PDF = path.resolve('docs/kicd/GRADE-9-AGRICULTURE-NUTRITION-1.pdf');
const USERNAME = 'test_reviewer_approval';
const created = [];

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

beforeAll(async () => {
  // Remove leftovers from an interrupted earlier run of this same fixture.
  const old = await authQueryOne(`SELECT id FROM profiles WHERE username=$1`, [USERNAME]);
  if (old) {
    await authQuery(`DELETE FROM audit_log WHERE actor_id=$1`, [old.id]);
    await authQuery(`DELETE FROM curriculum_candidates WHERE source_id IN
      (SELECT id FROM curriculum_sources WHERE subject IN ('Test Approval Design','Human Approval Design'))`);
    await authQuery(`DELETE FROM curriculum_sources WHERE subject IN ('Test Approval Design','Human Approval Design')`);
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
             'test-hash-approval',1,2026,'school_design','completed',100,TRUE,$2)
     RETURNING id`, [uploader.id, JSON.stringify([
      { name: 'outcome_count', status: 'fail', reason: 'outcome_count: expected 33, found 30' }
    ])]
  )).id;
  created.push({ table: 'curriculum_sources', id: sourceId });
  created.push({ table: 'source', id: sourceId });
  const candidateId = (await authQueryOne(
    `INSERT INTO curriculum_candidates
       (source_id, page_no, source_text, proposed_type, proposed_text, status,
        highlight_json, failed_checks)
     VALUES ($1,10,'Conservation of Resources','strand','Conservation of Resources','pending',
             $2,$3) RETURNING id`,
    [sourceId, JSON.stringify({ page_no: 10, x: 12, y: 34, text: 'Conservation of Resources',
      fontName: 'g_d0_f1', fontSize: 14 }),
      JSON.stringify(['outcome_count: expected 33, found 30'])]
  )).id;
  created.push({ table: 'curriculum_candidates', id: candidateId });
});

afterAll(async () => {
  const testUser = await authQueryOne(`SELECT id FROM profiles WHERE username=$1`, [USERNAME]);
  if (testUser) await authQuery(`DELETE FROM audit_log WHERE actor_id=$1`, [testUser.id]);
  for (const row of created.slice().reverse()) {
    if (row.table === 'source') {
      const source = await authQueryOne(`SELECT pdf_path FROM curriculum_sources WHERE id=$1`, [row.id]);
      if (source?.pdf_path && source.pdf_path !== '/uploads/test-approval.pdf') {
        const absolute = path.resolve(String(source.pdf_path).replace(/^\//, ''));
        if (fs.existsSync(absolute)) fs.unlinkSync(absolute);
      }
      continue;
    }
    await authQuery(`DELETE FROM ${row.table} WHERE id=$1`, [row.id]);
  }
});

describe('Test-account approval with review evidence', () => {
  it('shows page image, highlighted region and named failed checks on the review screen', async () => {
    const reviewer = await loginAs(USERNAME);
    const sourceId = created.find(r => r.table === 'source').id;
    const page = await reviewer.get(`/curriculum/${sourceId}/review`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Page image 10');
    expect(page.text).toContain('Highlighted region');
    expect(page.text).toContain('Conservation of Resources');
    expect(page.text).toContain('outcome_count: expected 33, found 30');
    expect(page.text).toContain('g_d0_f1');
    expect(page.text).toContain('Approve design');
  });

  it('records approval by the test account as approval_origin=test', async () => {
    const reviewer = await loginAs(USERNAME);
    const sourceId = created.find(r => r.table === 'source').id;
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
  });

  it('records a human reviewer as approval_origin=human', async () => {
    const uploader = await authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`);
    const sourceId = (await authQueryOne(
      `INSERT INTO curriculum_sources
         (grade, subject, pdf_path, uploaded_by, status, file_hash, source_type, processing_status)
       VALUES (9,'Human Approval Design','/uploads/human-approval.pdf',$1,'pending','test-hash-human',
               'school_design','completed') RETURNING id`, [uploader.id]
    )).id;
    created.push({ table: 'source', id: sourceId });
    const head = await loginAs('headteacher');
    const res = await head.post(`/curriculum/${sourceId}/approve-source`);
    expect(res.status).toBe(302);
    const source = await authQueryOne(`SELECT approval_origin FROM curriculum_sources WHERE id=$1`, [sourceId]);
    expect(source.approval_origin).toBe('human');
  });
});
