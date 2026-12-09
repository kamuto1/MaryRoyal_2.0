import { afterAll, describe, expect, it } from 'vitest';
import { authenticateTestUser } from './auth-helper.js';
import { authQuery, authQueryOne, queryAll, runWithSecurityContext } from '../../src/db/connection';

const title = `Learning workflow ${Date.now()}`;
let assignmentId;
let activityAuditId;

afterAll(async () => {
  if (activityAuditId) await authQuery('DELETE FROM audit_log WHERE id = $1', [activityAuditId]);
  if (!assignmentId) return;
  await authQuery("DELETE FROM audit_log WHERE table_name = 'learning_assignments' AND record_id = $1", [assignmentId]);
  await authQuery('DELETE FROM learning_assignment_results WHERE assignment_id = $1', [assignmentId]);
  await authQuery('DELETE FROM learning_assignments WHERE id = $1', [assignmentId]);
});

describe('learning assignments', () => {
  it('shows each assigned class once and provides a visual question editor', async () => {
    const teacher = await authenticateTestUser('teacher');
    const page = await teacher.get('/learning/assignments/new');
    expect(page.status, page.text).toBe(200);
    const classSelect = page.text.match(/<select id="class_id"[\s\S]*?<\/select>/)?.[0];
    expect(classSelect).toBeTruthy();
    const classIds = [...classSelect.matchAll(/<option value="([^"]+)"/g)]
      .map((option) => option[1])
      .filter(Boolean);
    expect(classIds.length).toBeGreaterThan(0);
    expect(new Set(classIds).size).toBe(classIds.length);
    expect(page.text).toContain('data-question-editor');
    expect(page.text).not.toContain('<textarea id="questions_json"');
  });

  it('publishes homework, protects answer keys, auto-marks a learner submission and releases a profile result', async () => {
    const teacher = await authenticateTestUser('teacher');
    const teacherProfile = await authQueryOne("SELECT id FROM profiles WHERE username = 'teacher'");
    const target = await authQueryOne(
      `SELECT class.id AS class_id, class.name AS class_name, subject.id AS subject_id,
              learner.id AS learner_id
       FROM class_subjects assignment
       JOIN classes class ON class.id = assignment.class_id
       JOIN subjects subject ON subject.id = assignment.subject_id
       JOIN learners learner ON learner.class_id = class.id AND learner.status = 'active'
       WHERE assignment.teacher_id = $1
         AND learner.user_id <> (SELECT id FROM profiles WHERE username = 'learner')
       ORDER BY class.id, subject.id LIMIT 1`, [teacherProfile.id]
    );
    expect(target).toBeTruthy();

    const created = await teacher.post('/learning/assignments').type('form').send({
      title,
      instructions: 'Complete the two questions.',
      class_id: target.class_id,
      subject_id: target.subject_id,
      assignment_type: 'homework',
      academic_year: '2027',
      term: '1',
      max_marks: '3',
      auto_mark: 'on',
      results_release: 'immediate',
      publish: 'publish',
      questions_json: JSON.stringify([
        { prompt: 'Choose the right answer', type: 'multiple_choice', options: ['A', 'B'], acceptedAnswers: ['B'], marks: 2 },
        { prompt: 'Write the word', type: 'short_answer', acceptedAnswers: ['river'], marks: 1 }
      ])
    });
    expect(created.status).toBe(302);
    assignmentId = created.headers.location.match(/\/learning\/assignments\/([0-9a-f-]+)/i)?.[1];
    expect(assignmentId).toBeTruthy();

    const questions = await authQuery(
      'SELECT id FROM learning_assignment_questions WHERE assignment_id = $1 ORDER BY position', [assignmentId]
    );
    const answerKey = await authQueryOne(
      'SELECT accepted_answers FROM learning_assignment_answer_keys WHERE question_id = $1', [questions.rows[0].id]
    );
    expect(answerKey.accepted_answers).toEqual(['B']);
    const teacherDetail = await teacher.get(`/learning/assignments/${assignmentId}`);
    expect(teacherDetail.status).toBe(200);

    const learnerProfile = await authQueryOne('SELECT user_id FROM learners WHERE id = $1', [target.learner_id]);
    const learnerUsername = await authQueryOne('SELECT username FROM profiles WHERE id = $1', [learnerProfile.user_id]);
    const learner = await authenticateTestUser(learnerUsername.username);
    const recipient = await authQueryOne(
      `SELECT assignment.status AS assignment_status, recipient.status AS recipient_status
       FROM learning_assignments assignment JOIN learning_assignment_recipients recipient ON recipient.assignment_id = assignment.id
       WHERE assignment.id = $1 AND recipient.learner_id = $2`, [assignmentId, target.learner_id]
    );
    expect(recipient?.assignment_status, JSON.stringify(recipient)).toBe('published');
    const learnerPage = await learner.get(`/learning/assignments/${assignmentId}`);
    expect(learnerPage.status, learnerPage.text).toBe(200);
    expect(learnerPage.text).not.toContain('acceptedAnswers');
    const visibleKeys = await runWithSecurityContext(
      { id: learnerProfile.user_id, role: 'learner' },
      () => queryAll('SELECT question_id FROM learning_assignment_answer_keys WHERE question_id = $1', [questions.rows[0].id])
    );
    expect(visibleKeys).toHaveLength(0);

    const savedDraft = await learner.post(`/learning/assignments/${assignmentId}/save`).type('form').send({
      answer_text: '',
      answers_json: JSON.stringify({ [questions.rows[0].id]: 'b' })
    });
    expect(savedDraft.status).toBe(302);
    expect((await authQueryOne('SELECT status FROM learning_submissions WHERE assignment_id = $1 AND learner_id = $2', [assignmentId, target.learner_id])).status).toBe('draft');

    const activityAudit = await authQueryOne(
      `SELECT id, after_data FROM audit_log
       WHERE actor_id = $1 AND action = 'SYSTEM_ACTIVITY' AND table_name = 'system_activity'
         AND after_data->>'route' = '/learning/assignments/:id/save'
       ORDER BY created_at DESC LIMIT 1`,
      [learnerProfile.user_id]
    );
    expect(activityAudit).toBeTruthy();
    expect(activityAudit.after_data).toMatchObject({ method: 'POST', status: 302 });
    activityAuditId = activityAudit.id;

    const director = await authenticateTestUser('director');
    const directorAudit = await director.get(`/audit/${activityAudit.id}`);
    expect(directorAudit.status).toBe(200);
    expect(directorAudit.text).toContain('/learning/assignments/:id/save');

    const submitted = await learner.post(`/learning/assignments/${assignmentId}/submit`).type('form').send({
      answer_text: '',
      answers_json: JSON.stringify({ [questions.rows[0].id]: 'b', [questions.rows[1].id]: 'river' })
    });
    expect(submitted.status).toBe(302);
    const result = await authQueryOne(
      'SELECT score, max_marks, percentage, marking_method FROM learning_assignment_results WHERE assignment_id = $1', [assignmentId]
    );
    expect(result).toMatchObject({ score: '3.00', max_marks: '3.00', percentage: '100.00', marking_method: 'automatic' });
    const learningHub = await learner.get('/learning');
    expect(learningHub.status, learningHub.text).toBe(200);
    expect(learningHub.text).toContain(title);
    expect(learningHub.text).toContain('Auto Marked');
    expect((await learner.get('/learning/progress')).text).toContain(title);
    const teacherPage = await teacher.get(`/learning/assignments/${assignmentId}`);
    expect(teacherPage.text).toContain('100');

    const submission = await authQueryOne('SELECT id FROM learning_submissions WHERE assignment_id = $1 AND learner_id = $2', [assignmentId, target.learner_id]);
    expect((await teacher.post(`/learning/assignments/${assignmentId}/submissions/${submission.id}/mark`).type('form').send({ score: '2', feedback: 'Good work. Review the second answer.' })).status).toBe(302);
    expect((await authQueryOne('SELECT COUNT(*)::int AS count FROM learning_assignment_results WHERE submission_id = $1', [submission.id])).count).toBe(2);
    expect((await teacher.post(`/learning/assignments/${assignmentId}/submissions/${submission.id}/return`).type('form').send({ feedback: 'Try the second question again.' })).status).toBe(302);
    expect((await learner.get(`/learning/assignments/${assignmentId}`)).text).toContain('Returned for improvement');
    expect((await learner.post(`/learning/assignments/${assignmentId}/submit`).type('form').send({
      answer_text: '',
      answers_json: JSON.stringify({ [questions.rows[0].id]: 'B', [questions.rows[1].id]: 'river' })
    })).status).toBe(302);
    expect((await authQueryOne('SELECT version FROM learning_submissions WHERE id = $1', [submission.id])).version).toBe(3);
  });
});
