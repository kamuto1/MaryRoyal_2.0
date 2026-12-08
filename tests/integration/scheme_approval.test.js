import { authenticateTestUser } from './auth-helper.js';
/** DEC-057: one-step approval, self-approval refusal and read-only approved schemes. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

const ids = [];
let pending;
beforeAll(async () => {
  const author = await authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`);
  const subject = await authQueryOne(`SELECT id FROM subjects LIMIT 1`);
  const klass = await authQueryOne(`SELECT id, grade FROM classes LIMIT 1`);
  pending = await authQueryOne(
    `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status)
     VALUES ($1,$2,$3,$4,1,2026,'pending_approval') RETURNING id`, [author.id, subject.id, klass.id, klass.grade]
  );
  ids.push(pending.id);
  await authQuery(
    `INSERT INTO scheme_weeks (scheme_id, week_number, lesson_number, learning_outcomes, suggested_resources,
      assessment, columns_json) VALUES ($1,1,1,'Outcome','Resource one\nResource two\nResource three',
      'Check one\nCheck two\nCheck three',$2)`,
    [pending.id, JSON.stringify({ shortfalls: [] })]
  );
});
afterAll(async () => {
  for (const id of ids) {
    await authQuery(`DELETE FROM scheme_weeks WHERE scheme_id=$1`, [id]);
    await authQuery(`DELETE FROM schemes WHERE id=$1`, [id]);
  }
});

describe('One-step scheme approval', () => {
  it('shows the author their pending scheme but never allows self-approval', async () => {
    const author = await loginAs('teacher');
    const page = await author.get(`/schemes/${pending.id}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Pending Approval');
    expect((await author.post(`/schemes/${pending.id}/approve`)).status).toBe(403);
    expect((await authQueryOne(`SELECT status FROM schemes WHERE id=$1`, [pending.id])).status).toBe('pending_approval');
  });

  it('shows reviewers a complete weekly lesson and clear approve or return actions', async () => {
    const verifier = await loginAs('headteacher');
    const page = await verifier.get(`/schemes/${pending.id}`);
    expect(page.status).toBe(200);
    for (const section of [
      'Strand', 'Sub-strand', 'Specific learning outcomes', 'Key inquiry questions',
      'Learning experiences', 'Assessment', 'Suggested learning resources'
    ]) {
      expect(page.text).toContain(section);
    }
    expect(page.text).toContain('Approve scheme');
    expect(page.text).toContain('Return for changes');
    expect(page.text).not.toContain('name="outcomes_');
  });

  it('hides the teacher column and keeps pending schemes ahead of newer saved work', async () => {
    const saved = await authQueryOne(
      `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status)
       SELECT teacher_id, subject_id, class_id, grade, 1, 2099, 'saved' FROM schemes WHERE id=$1 RETURNING id`,
      [pending.id]
    );
    ids.push(saved.id);
    const verifier = await loginAs('headteacher');
    const page = await verifier.get('/schemes');
    expect(page.status).toBe(200);
    expect(page.text).not.toContain('<th>Teacher</th>');
    expect(page.text.indexOf(`/schemes/${pending.id}`)).toBeLessThan(page.text.indexOf(`/schemes/${saved.id}`));
  });

  it('saves inquiry questions and assessment with the other weekly fields', async () => {
    const owner = await authQueryOne(`SELECT id FROM profiles WHERE username='headteacher'`);
    const draft = await authQueryOne(
      `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status)
       SELECT $1, subject_id, class_id, grade, 1, 2026, 'draft' FROM schemes WHERE id=$2 RETURNING id`,
      [owner.id, pending.id]
    );
    ids.push(draft.id);
    const week = await authQueryOne(
      `INSERT INTO scheme_weeks (scheme_id, week_number, learning_outcomes)
       VALUES ($1,1,'Original outcome') RETURNING id`,
      [draft.id]
    );
    const editor = await loginAs('headteacher');
    const res = await editor.post(`/schemes/${draft.id}/save`).type('form').send({
      [`outcomes_${week.id}`]: 'Learners identify the main idea.',
      [`activities_${week.id}`]: 'Discuss and demonstrate.',
      [`resources_${week.id}`]: 'Chart and real objects.',
      [`questions_${week.id}`]: 'What do you notice?',
      [`assessment_${week.id}`]: 'Explain one example.'
    });
    expect(res.status).toBe(302);
    const saved = await authQueryOne(
      `SELECT learning_outcomes, activities, suggested_resources, key_inquiry_questions, assessment
       FROM scheme_weeks WHERE id=$1`,
      [week.id]
    );
    expect(saved).toMatchObject({
      learning_outcomes: 'Learners identify the main idea.',
      activities: 'Discuss and demonstrate.',
      suggested_resources: 'Chart and real objects.',
      key_inquiry_questions: 'What do you notice?',
      assessment: 'Explain one example.'
    });
  });

  it('approves in one action and records verifier, time and human origin', async () => {
    const verifier = await loginAs('headteacher');
    const res = await verifier.post(`/schemes/${pending.id}/approve`);
    expect(res.status).toBe(302);
    const row = await authQueryOne(`SELECT status, approved_by, approved_at, approval_origin FROM schemes WHERE id=$1`, [pending.id]);
    expect(row.status).toBe('approved');
    expect(row.approved_by).toBeTruthy();
    expect(row.approved_at).toBeTruthy();
    expect(row.approval_origin).toBe('human');
  });

  it('disables approval while a shortfall remains on screen', async () => {
    const verifier = await loginAs('headteacher');
    const row = await authQueryOne(
      `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status)
       SELECT teacher_id, subject_id, class_id, grade, term, year, 'pending_approval' FROM schemes WHERE id=$1 RETURNING id`,
      [pending.id]
    );
    ids.push(row.id);
    await authQuery(
      `INSERT INTO scheme_weeks (scheme_id, week_number, lesson_number, columns_json)
       VALUES ($1,1,1,$2)`, [row.id, JSON.stringify({ shortfalls: ['At least 3 learning resources are required.'] })]
    );
    const page = await verifier.get(`/schemes/${row.id}`);
    expect(page.text).toContain('data-shortfalls');
    expect(page.text).toMatch(/Approve scheme<\/button>/);
    expect(page.text).toContain('disabled');
  });

  it('makes an approved scheme read-only', async () => {
    const author = await loginAs('teacher');
    const page = await author.get(`/schemes/${pending.id}`);
    expect(page.text).not.toContain('Submit for Approval');
    expect((await author.post(`/schemes/${pending.id}/save`).type('form').send({})).status).toBe(403);
  });

  it('returns with a comment as an alternative decision', async () => {
    const next = await authQueryOne(
      `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status)
       SELECT teacher_id, subject_id, class_id, grade, term, year, 'pending_approval' FROM schemes WHERE id=$1 RETURNING id`,
      [pending.id]
    );
    ids.push(next.id);
    const verifier = await loginAs('deputy');
    expect((await verifier.post(`/schemes/${next.id}/return`).type('form').send({ comment: 'Add more resources' })).status).toBe(302);
    const row = await authQueryOne(`SELECT status, approval_comment FROM schemes WHERE id=$1`, [next.id]);
    expect(row.status).toBe('returned');
    expect(row.approval_comment).toBe('Add more resources');
  });
});
