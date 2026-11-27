import { authenticateTestUser } from './auth-helper.js';
/** DEC-056/DEC-054: progress is counted from confirmed scheme weeks; unapproved schemes show Awaiting approval. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

const clean = { sources: [], subjects: [], schemes: [] };

async function createFixture(subjectName, schemeStatus, confirmedCount) {
  const teacher = await authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`);
  const klass = await authQueryOne(`SELECT id FROM classes LIMIT 1`);
  const subject = await authQueryOne(
    `INSERT INTO subjects (name) VALUES ($1) RETURNING id`, [subjectName]
  );
  const source = await authQueryOne(
    `INSERT INTO curriculum_sources (grade, subject, pdf_path, status, processing_status, processing_progress)
     VALUES (9, $1, '/uploads/progress-test.pdf', 'approved', 'completed', 100) RETURNING id`,
    [subjectName]
  );
  const scheme = await authQueryOne(
    `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status, approval_origin)
     VALUES ($1,$2,$3,9,1,2026,$4,'human') RETURNING id`,
    [teacher.id, subject.id, klass.id, schemeStatus]
  );
  const weekIds = [];
  for (let i = 0; i < 4; i++) {
    const confirmed = i < confirmedCount;
    const week = await authQueryOne(
      `INSERT INTO scheme_weeks (scheme_id, week_number, lesson_number, taught_confirmed_at)
       VALUES ($1,$2,1,$3) RETURNING id`,
      [scheme.id, i + 1, confirmed ? new Date().toISOString() : null]
    );
    weekIds.push(week.id);
  }
  clean.sources.push(source.id);
  clean.subjects.push(subject.id);
  clean.schemes.push(scheme.id);
  return { subjectName, weekIds };
}

beforeAll(async () => {
  await createFixture('Progress Approved Subject', 'approved', 2);
  await createFixture('Progress Pending Subject', 'pending_approval', 1);
});

afterAll(async () => {
  for (const id of clean.schemes) await authQuery(`DELETE FROM scheme_weeks WHERE scheme_id=$1`, [id]);
  for (const id of clean.schemes) await authQuery(`DELETE FROM schemes WHERE id=$1`, [id]);
  for (const id of clean.sources) await authQuery(`DELETE FROM curriculum_sources WHERE id=$1`, [id]);
  for (const id of clean.subjects) await authQuery(`DELETE FROM subjects WHERE id=$1`, [id]);
});

describe('Progress from confirmed scheme weeks', () => {
  it('counts confirmed weeks for an approved scheme', async () => {
    const dev = await loginAs('dev');
    const page = await dev.get('/curriculum/progress');
    expect(page.status).toBe(200);
    // Approved scheme with 2 of 4 weeks confirmed → 2 / 4 · 50%.
    expect(page.text).toMatch(/Progress Approved Subject[\s\S]*?2 \/ 4 · 50%/);
  });

  it('shows Awaiting approval when the scheme is not approved', async () => {
    const dev = await loginAs('dev');
    const page = await dev.get('/curriculum/progress');
    expect(page.status).toBe(200);
    expect(page.text).toMatch(/Progress Pending Subject[\s\S]*?Awaiting approval/);
  });
});
