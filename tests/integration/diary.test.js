import { authenticateTestUser } from './auth-helper.js';
/**
 * Stage D: Teacher-to-Parent Diary Integration Tests
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

describe('Stage D: Teacher-to-Parent Diary', () => {
  let teacherUser;
  let deputyUser;
  let headTeacherUser;
  let directorUser;
  let devUser;
  let staffUser;
  let secretaryUser;
  let accountantUser;
  let learnerUser;
  let parentUser;

  let teacherClass;
  let otherClass;
  let guardianWithTwoLearners;
  let parentGuardian;
  let learnerWithoutGuardian;

  beforeAll(async () => {
    teacherUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'teacher'`);
    deputyUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'deputy'`);
    headTeacherUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'headteacher'`);
    directorUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'director'`);
    devUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'dev'`);
    staffUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'staff'`);
    secretaryUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'secretary'`);
    accountantUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'accountant'`);
    learnerUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'learner'`);
    parentUser = await authQueryOne(`SELECT id, username FROM profiles WHERE username = 'parent'`);

    // Teacher's assigned class
    teacherClass = await authQueryOne(
      `SELECT c.id, c.name FROM classes c
       JOIN class_subjects cs ON cs.class_id = c.id
       WHERE cs.teacher_id = $1 LIMIT 1`,
      [teacherUser.id]
    );

    // Class teacher does NOT teach
    otherClass = await authQueryOne(
      `SELECT c.id, c.name FROM classes c
       JOIN learners l ON l.class_id = c.id AND l.status = 'active'
       WHERE NOT EXISTS (
         SELECT 1 FROM class_subjects cs WHERE cs.class_id = c.id AND cs.teacher_id = $1
       ) AND c.class_teacher_id <> $1
       LIMIT 1`,
      [teacherUser.id]
    );

    // Clean up test diary data
    await authQuery(`DELETE FROM diary_replies`);
    await authQuery(`DELETE FROM diary_recipients`);
    await authQuery(`DELETE FROM diary_skipped`);
    await authQuery(`DELETE FROM diary_message_learners`);
    await authQuery(`DELETE FROM diary_messages`);

    // Ensure a guardian linked to 2 learners exists for testing consolidation
    const g = await authQueryOne(
      `SELECT g.id, g.user_id, COUNT(lg.learner_id) AS cnt
       FROM guardians g
       JOIN learner_guardians lg ON lg.guardian_id = g.id
       GROUP BY g.id, g.user_id
       HAVING COUNT(lg.learner_id) >= 2
       LIMIT 1`
    );
    if (g) {
      guardianWithTwoLearners = g;
    } else {
      // Create guardian linked to 2 learners
      const l1 = await authQueryOne(`SELECT id, full_name FROM learners ORDER BY admission_no LIMIT 1`);
      const l2 = await authQueryOne(`SELECT id, full_name FROM learners ORDER BY admission_no OFFSET 1 LIMIT 1`);
      const ng = await authQueryOne(
        `INSERT INTO guardians (user_id, full_name, phone, relationship)
         VALUES ($1, 'Dual Guardian', '0700111222', 'Parent') RETURNING id`,
        [parentUser.id]
      );
      await authQuery(`INSERT INTO learner_guardians (learner_id, guardian_id) VALUES ($1, $2)`, [l1.id, ng.id]);
      await authQuery(`INSERT INTO learner_guardians (learner_id, guardian_id) VALUES ($1, $2)`, [l2.id, ng.id]);
      guardianWithTwoLearners = ng;
    }

    // Ensure parent test user has a linked guardian
    parentGuardian = await authQueryOne(
      `SELECT g.id FROM guardians g WHERE g.user_id = $1`,
      [parentUser.id]
    );
    if (!parentGuardian) {
      parentGuardian = await authQueryOne(
        `INSERT INTO guardians (user_id, full_name, phone, relationship)
         VALUES ($1, 'Test Parent Guardian', '0711000999', 'Mother') RETURNING id`,
        [parentUser.id]
      );
    }

    // Ensure a learner with NO linked guardian exists for testing skipped recording
    learnerWithoutGuardian = await authQueryOne(
      `SELECT l.id, l.full_name, l.class_id FROM learners l
       WHERE NOT EXISTS (SELECT 1 FROM learner_guardians lg WHERE lg.learner_id = l.id)
       LIMIT 1`
    );
    if (!learnerWithoutGuardian) {
      // Create a test learner with no guardian
      learnerWithoutGuardian = await authQueryOne(
        `INSERT INTO learners (admission_no, full_name, class_id, status)
         VALUES ('TEST-NO-GUARD', 'Orphan Test Learner', $1, 'active') RETURNING id, full_name, class_id`,
        [teacherClass ? teacherClass.id : '81231a4f-e6e9-4f07-9380-21ce418c4d78']
      );
    }
  });

  afterAll(async () => {
    // Clean up test diary data
    await authQuery(`DELETE FROM diary_replies`);
    await authQuery(`DELETE FROM diary_recipients`);
    await authQuery(`DELETE FROM diary_skipped`);
    await authQuery(`DELETE FROM diary_message_learners`);
    await authQuery(`DELETE FROM diary_messages`);
    await authQuery(`DELETE FROM learners WHERE admission_no = 'TEST-NO-GUARD'`);
  });

  // -------------------------------------------------------------------------
  // 1. Permissions across roles
  // -------------------------------------------------------------------------
  describe('Permissions across roles', () => {
    it('Learner has NO diary access (403)', async () => {
      const agent = await loginAs('learner');
      const res = await agent.get('/diary');
      expect(res.status).toBe(403);
    });

    it('Non-teaching staff has NO diary access (403)', async () => {
      const agent = await loginAs('staff');
      const res = await agent.get('/diary');
      expect(res.status).toBe(403);
    });

    it('Secretary has NO diary access (403)', async () => {
      const agent = await loginAs('secretary');
      const res = await agent.get('/diary');
      expect(res.status).toBe(403);
    });

    it('Accountant has NO diary access (403)', async () => {
      const agent = await loginAs('accountant');
      const res = await agent.get('/diary');
      expect(res.status).toBe(403);
    });

    it('Developer has NO diary access (403)', async () => {
      const agent = await loginAs('dev');
      const res = await agent.get('/diary');
      expect([403, 302]).toContain(res.status);
    });

    it('Teacher has diary access (200) and can compose', async () => {
      const agent = await loginAs('teacher');
      const r1 = await agent.get('/diary');
      const r2 = await agent.get('/diary/compose');
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
    });

    it('Parent has diary access (200) but cannot access compose (403)', async () => {
      const agent = await loginAs('parent');
      const r1 = await agent.get('/diary');
      const r2 = await agent.get('/diary/compose');
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(403);
    });
  });

  // -------------------------------------------------------------------------
  // 2. Targeting Boundaries & Guardian Consolidation
  // -------------------------------------------------------------------------
  describe('Targeting & Consolidation', () => {
    it('Teacher cannot target a class they do not teach (403)', async () => {
      if (!otherClass) return;
      const agent = await loginAs('teacher');
      const res = await agent
        .post('/diary/preview')
        .type('form')
        .send({
          grade_id: otherClass.id,
          subject: 'Unauthorized target',
          body: 'Hello class'
        });
      expect(res.status).toBe(403);
    });

    it('Preview shows targeting breakdown: learner count, guardian count, skipped count', async () => {
      if (!teacherClass) return;
      const agent = await loginAs('teacher');
      const res = await agent
        .post('/diary/preview')
        .type('form')
        .send({
          grade_id: teacherClass.id,
          subject: 'Term Review Meeting',
          body: 'Please attend the academic review meeting this Friday.',
          allow_replies: 'true'
        });
      expect(res.status).toBe(200);
      expect(res.text).toContain('Confirm Diary Message');
      expect(res.text).toContain('Targeted Learners');
      expect(res.text).toContain('Guardians Receiving');
    });

    it('Guardian of 2 selected learners receives exactly ONE consolidated message naming both children', async () => {
      // Find the 2 learners for guardianWithTwoLearners
      const pair = await authQuery(
        `SELECT l.id, l.full_name FROM learners l
         JOIN learner_guardians lg ON lg.learner_id = l.id
         WHERE lg.guardian_id = $1 LIMIT 2`,
        [guardianWithTwoLearners.id]
      );
      if (pair.rows.length < 2) return;

      const agent = await loginAs('headteacher');
      const res = await agent
        .post('/diary/send')
        .type('form')
        .send({
          learner_ids: [pair.rows[0].id, pair.rows[1].id],
          subject: 'Progress Update for Your Children',
          body: 'Both learners performed excellently this term.',
          allow_replies: 'true'
        });
      expect(res.status).toBe(302);

      const msg = await authQueryOne(
        `SELECT id FROM diary_messages WHERE subject = 'Progress Update for Your Children' ORDER BY sent_at DESC LIMIT 1`
      );
      expect(msg).not.toBeNull();

      // Check recipient row
      const recipients = await authQuery(
        `SELECT * FROM diary_recipients WHERE message_id = $1 AND guardian_id = $2`,
        [msg.id, guardianWithTwoLearners.id]
      );
      // Exactly ONE recipient row for this guardian
      expect(recipients.rows.length).toBe(1);
      // Learner names should include both children
      expect(recipients.rows[0].learner_names).toContain(pair.rows[0].full_name);
      expect(recipients.rows[0].learner_names).toContain(pair.rows[1].full_name);
    });

    it('Learners with no linked guardian are skipped and recorded in diary_skipped', async () => {
      const agent = await loginAs('headteacher');
      const res = await agent
        .post('/diary/send')
        .type('form')
        .send({
          learner_ids: [learnerWithoutGuardian.id],
          subject: 'Notice for unlinked learner',
          body: 'Testing skipped recording',
          allow_replies: 'false'
        });
      expect(res.status).toBe(302);

      const msg = await authQueryOne(
        `SELECT id FROM diary_messages WHERE subject = 'Notice for unlinked learner' ORDER BY sent_at DESC LIMIT 1`
      );
      expect(msg).not.toBeNull();

      // Verify skipped record
      const skipped = await authQueryOne(
        `SELECT * FROM diary_skipped WHERE message_id = $1 AND learner_id = $2`,
        [msg.id, learnerWithoutGuardian.id]
      );
      expect(skipped).not.toBeNull();
      expect(skipped.reason).toContain('No linked guardian');
    });
  });

  // -------------------------------------------------------------------------
  // 3. Rate Limits
  // -------------------------------------------------------------------------
  describe('Rate Limits Enforcement', () => {
    it('Refuses 4th grade-wide broadcast in one day', async () => {
      const agent = await loginAs('headteacher');

      // Send 3 grade-wide messages
      for (let i = 1; i <= 3; i++) {
        await agent
          .post('/diary/send')
          .type('form')
          .send({
            grade_id: teacherClass.id,
            subject: `Grade Broadcast ${i}`,
            body: `Broadcast body ${i}`,
            confirm_grade_wide: 'true'
          });
      }

      // 4th send must be rejected
      const fourth = await agent
        .post('/diary/send')
        .type('form')
        .send({
          grade_id: teacherClass.id,
          subject: 'Grade Broadcast 4 (Should Fail)',
          body: 'This broadcast exceeds the daily limit',
          confirm_grade_wide: 'true'
        });
      expect(fourth.status).toBe(302);
      expect(decodeURIComponent(fourth.headers.location)).toContain('Maximum 3 grade-wide messages per day');
    });

    it('Refuses 11th message by one sender in one day', async () => {
      const agent = await loginAs('teacher');

      // Seed 10 direct messages for teacher today
      for (let i = 1; i <= 10; i++) {
        await authQuery(
          `INSERT INTO diary_messages (sender_id, subject, body, sent_at)
           VALUES ($1, $2, $3, NOW())`,
          [teacherUser.id, `Daily Limit Fill ${i}`, 'Body']
        );
      }

      // 11th send must be refused
      const eleventh = await agent
        .post('/diary/send')
        .type('form')
        .send({
          learner_ids: [learnerWithoutGuardian.id],
          subject: 'Eleventh Message Attempt',
          body: 'Should be refused by daily limit'
        });
      expect(eleventh.status).toBe(302);
      expect(decodeURIComponent(eleventh.headers.location)).toContain('Maximum 10 messages per day');

      // Clean up rate-limit fill records
      await authQuery(`DELETE FROM diary_messages WHERE subject LIKE 'Daily Limit Fill %'`);
    });
  });

  // -------------------------------------------------------------------------
  // 4. Threading, Replies, and Governance
  // -------------------------------------------------------------------------
  describe('Thread Replies & Governance', () => {
    let testThreadId;
    let noReplyThreadId;

    beforeAll(async () => {
      // Thread with replies allowed
      const m1 = await authQueryOne(
        `INSERT INTO diary_messages (sender_id, subject, body, allow_replies)
         VALUES ($1, 'Discussion on Sports Day', 'Sports Day is on Friday.', TRUE) RETURNING id`,
        [teacherUser.id]
      );
      testThreadId = m1.id;
      // Add parent as recipient
      await authQuery(
        `INSERT INTO diary_recipients (message_id, guardian_id, learner_names)
         VALUES ($1, $2, 'Brian Ouma')`,
        [testThreadId, parentGuardian.id]
      );

      // Thread with replies disabled
      const m2 = await authQueryOne(
        `INSERT INTO diary_messages (sender_id, subject, body, allow_replies)
         VALUES ($1, 'Announcement: Fee Deadline', 'Fees due on 30th.', FALSE) RETURNING id`,
        [directorUser.id]
      );
      noReplyThreadId = m2.id;
      await authQuery(
        `INSERT INTO diary_recipients (message_id, guardian_id, learner_names)
         VALUES ($1, $2, 'Brian Ouma')`,
        [noReplyThreadId, parentGuardian.id]
      );
    });

    it('Parent can reply when allow_replies is true', async () => {
      const parentAgent = await loginAs('parent');
      const res = await parentAgent
        .post(`/diary/${testThreadId}/reply`)
        .type('form')
        .send({ body: 'Thank you teacher, Brian will attend.' });
      expect(res.status).toBe(302);

      const reply = await authQueryOne(
        `SELECT * FROM diary_replies WHERE message_id = $1 AND parent_id = $2`,
        [testThreadId, parentUser.id]
      );
      expect(reply).not.toBeNull();
      expect(reply.body).toBe('Thank you teacher, Brian will attend.');
    });

    it('Parent cannot reply when allow_replies is false', async () => {
      const parentAgent = await loginAs('parent');
      const res = await parentAgent
        .post(`/diary/${noReplyThreadId}/reply`)
        .type('form')
        .send({ body: 'Trying to reply to disabled thread' });
      expect(res.status).toBe(302);
      expect(decodeURIComponent(res.headers.location)).toContain('Replies are disabled');
    });

    it('Deputy can read all diary messages but cannot reply (403)', async () => {
      const deputyAgent = await loginAs('deputy');
      // Read thread: 200
      const readRes = await deputyAgent.get(`/diary/${testThreadId}`);
      expect(readRes.status).toBe(200);

      // Reply attempt: 403
      const replyRes = await deputyAgent
        .post(`/diary/${testThreadId}/reply`)
        .type('form')
        .send({ body: 'Deputy attempting to reply' });
      expect(replyRes.status).toBe(403);
    });
  });

  // -------------------------------------------------------------------------
  // 5. Learner search (no full roster)
  // -------------------------------------------------------------------------
  describe('Learner search in compose', () => {
    it('does not load the full learner list and asks for at least 2 characters', async () => {
      const agent = await loginAs('teacher');
      const blank = await agent.get('/diary/compose');
      expect(blank.status).toBe(200);
      expect(blank.text).toContain('id="q"');
      expect(blank.text).toContain('No learners selected yet');
      expect(blank.text).not.toContain('name="learner_ids" value=');

      const oneChar = await agent.get('/diary/compose?q=A');
      expect(oneChar.text).toContain('Type at least 2 characters');
    });

    it('finds a learner by part of a name and by admission number, limited to own classes', async () => {
      const agent = await loginAs('teacher');
      const inClass = await authQueryOne(
        `SELECT l.id, l.full_name, l.admission_no FROM learners l
         JOIN classes c ON c.id=l.class_id
         LEFT JOIN class_subjects cs ON cs.class_id=c.id AND cs.teacher_id=$1
         WHERE l.status='active' AND (cs.teacher_id=$1 OR c.class_teacher_id=$1) LIMIT 1`,
        [teacherUser.id]
      );
      if (!inClass) throw new Error('No learner in teacher classes for search test.');

      const byName = await agent.get('/diary/compose?q=' + encodeURIComponent(inClass.full_name.slice(0, 4)));
      expect(byName.status).toBe(200);
      expect(byName.text).toContain(inClass.admission_no);
      const rows = (byName.text.match(/name="add_learner"/g) || []).length;
      expect(rows).toBeLessThanOrEqual(10);

      const byAdmission = await agent.get('/diary/compose?q=' + encodeURIComponent(inClass.admission_no));
      expect(byAdmission.text).toContain(inClass.full_name);
    });

    it('adds and removes a removable recipient chip without JavaScript', async () => {
      const agent = await loginAs('teacher');
      const learner = await authQueryOne(
        `SELECT l.id, l.full_name FROM learners l JOIN classes c ON c.id=l.class_id
         LEFT JOIN class_subjects cs ON cs.class_id=c.id AND cs.teacher_id=$1
         WHERE l.status='active' AND (cs.teacher_id=$1 OR c.class_teacher_id=$1) LIMIT 1`,
        [teacherUser.id]
      );
      const added = await agent.post('/diary/compose').type('form').send({
        q: learner.full_name.slice(0, 4), add_learner: learner.id,
        subject: 'Search test subject', body: 'Search test body', allow_replies: 'true'
      });
      expect(added.status).toBe(200);
      expect(added.text).toContain(learner.full_name);
      expect((added.text.match(/name="learner_ids"/g) || []).length).toBeGreaterThan(0);

      const removed = await agent.post('/diary/compose').type('form').send({
        q: learner.full_name.slice(0, 4), remove_learner: learner.id,
        learner_ids: [learner.id], subject: 'Search test subject',
        body: 'Search test body', allow_replies: 'true'
      });
      expect(removed.status).toBe(200);
      expect(removed.text).toContain('No learners selected yet');
    });
  });
});
