import { authenticateTestUser } from './auth-helper.js';
/**
 * Stage F: Learner and Parent Views Verification Integration Tests
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

async function getReportCard(agent, examId, learnerId) {
  const legacyRoute = await agent.get(`/exams/${examId}/report-card/${learnerId}`);
  if (legacyRoute.status !== 302) return legacyRoute;
  expect(legacyRoute.headers.location).toMatch(/^\/exams\/term-report\/\d{4}\/\d+\/[0-9a-f-]+$/i);
  return agent.get(legacyRoute.headers.location);
}

describe('Stage F: Learner & Parent Views Scoping', () => {
  let learnerUser;
  let parentUser;
  let learnerRecord;
  let otherLearner;
  let examRecord;

  beforeAll(async () => {
    learnerUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'learner'`);
    parentUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'parent'`);

    learnerRecord = await authQueryOne(`SELECT * FROM learners WHERE user_id = $1`, [learnerUser.id]);
    otherLearner = await authQueryOne(
      `SELECT * FROM learners WHERE id != $1 AND user_id IS NOT NULL LIMIT 1`,
      [learnerRecord ? learnerRecord.id : '00000000-0000-0000-0000-000000000000']
    );

    examRecord = await authQueryOne(`SELECT id, name FROM exams ORDER BY created_at DESC LIMIT 1`);
  });

  // =========================================================================
  // 1. Learner View
  // =========================================================================
  describe('Learner Home Screen & Privacy', () => {
    it('Learner sees own results, attendance, timetable, fee balance, and complaints on dashboard', async () => {
      const learnerAgent = await loginAs('learner');
      const res = await learnerAgent.get('/dashboard');
      expect(res.status).toBe(200);

      // Verify presence of core sections
      expect(res.text).toContain('My Exam Results');
      expect(res.text).toContain('My Attendance');
      expect(res.text).toContain('Class Timetable');
      expect(res.text).toContain('Fee Status');
      expect(res.text).toContain('My Complaints');

      // Verify admission number displayed
      expect(res.text).toContain(learnerRecord.admission_no);
    });

    it('Learner cannot see administrative menus or routes (403)', async () => {
      const learnerAgent = await loginAs('learner');

      // Admin routes
      expect((await learnerAgent.get('/staff')).status).toBe(403);
      expect((await learnerAgent.get('/payroll')).status).toBe(403);
      expect((await learnerAgent.get('/audit')).status).toBe(403);
      expect((await learnerAgent.get('/dev')).status).toBe(403);
      expect((await learnerAgent.get('/welfare')).status).toBe(403);
      expect((await learnerAgent.get('/diary/compose')).status).toBe(403);
      expect((await learnerAgent.get('/finance')).status).toBe(403);
    });

    it('Learner cannot access another learner report card or results (403/404)', async () => {
      if (!otherLearner || !examRecord) return;
      const learnerAgent = await loginAs('learner');

      const otherCard = await getReportCard(learnerAgent, examRecord.id, otherLearner.id);
      expect(otherCard.status).toBe(403);
    });
  });

  // =========================================================================
  // 2. Parent View
  // =========================================================================
  describe('Parent Home Screen & Privacy', () => {
    it('Parent can open the linked fee statement page', async () => {
      const parentAgent = await loginAs('parent');
      const res = await parentAgent.get('/finance/my-statement');
      expect(res.status).toBe(200);
      expect(res.text).toContain('Children’s Fee Statements');
    });

    it('Parent dashboard displays linked children separately with fee balance, results, and attendance', async () => {
      const parentAgent = await loginAs('parent');
      const res = await parentAgent.get('/dashboard');
      expect(res.status).toBe(200);

      expect(res.text).toContain('My children');
      expect(res.text).toContain('Academic Performance');
      expect(res.text).toContain('Attendance Records');
      expect(res.text).toContain('Teacher Diary');
      expect(res.text).toContain('Fee Statement');
      expect(res.text).toContain('Complaints');
    });

    it('Parent cannot access report cards or data for unlinked children (403)', async () => {
      const parentAgent = await loginAs('parent');

      // Find an unlinked learner
      const unlinkedLearner = await authQueryOne(
        `SELECT l.id, l.full_name FROM learners l
         WHERE NOT EXISTS (
           SELECT 1 FROM learner_guardians lg
           JOIN guardians g ON g.id = lg.guardian_id
           WHERE lg.learner_id = l.id AND g.user_id = $1
         ) LIMIT 1`,
        [parentUser.id]
      );

      if (unlinkedLearner && examRecord) {
        const res = await getReportCard(parentAgent, examRecord.id, unlinkedLearner.id);
        expect(res.status).toBe(403);

        const feeRes = await parentAgent.get(`/finance/my-statement?learner_id=${unlinkedLearner.id}`);
        expect(feeRes.status).toBe(403);
      }
    });
  });

  describe('Director parent directory', () => {
    it('shows parent and guardian records only to an authorized administrator', async () => {
      const directorAgent = await loginAs('director');
      const directory = await directorAgent.get('/learners/parents').query({ search: parentUser.username });
      expect(directory.status).toBe(200);
      expect(directory.text).toContain('Parents &amp; Guardians');
      expect(directory.text).toContain('Linked learners');
      expect(directory.text).toContain('Parent accounts &amp; guardians');
      const pagedDirectory = await directorAgent.get('/learners/parents');
      expect(pagedDirectory.status).toBe(200);
      expect(pagedDirectory.text).toContain('Page 1 of');

      const guardian = await authQueryOne(
        'SELECT id FROM guardians WHERE user_id = $1',
        [parentUser.id]
      );
      const profilePath = guardian
        ? `/learners/parents/guardian/${guardian.id}`
        : `/learners/parents/account/${parentUser.id}`;
      const profile = await directorAgent.get(profilePath);
      expect(profile.status).toBe(200);
      expect(profile.text).toContain(parentUser.username);
      expect(directory.text).toContain(profilePath);

      const parentAgent = await loginAs('parent');
      expect((await parentAgent.get('/learners/parents')).status).toBe(403);
      expect((await parentAgent.get(profilePath)).status).toBe(403);
    });
  });
});
