import { afterAll, describe, expect, it } from 'vitest';
import { authenticateTestUser } from './auth-helper.js';
import { authQuery, authQueryOne } from '../../src/db/connection';

const title = `Independent learning ${Date.now()}`;
let courseId;

afterAll(async () => {
  if (!courseId) return;
  await authQuery(
    `DELETE FROM audit_log WHERE (table_name = 'learning_courses' AND record_id = $1)
      OR (table_name = 'learning_course_enrollments' AND record_id IN
        (SELECT id FROM learning_course_enrollments WHERE course_id = $1))`, [courseId]
  );
  await authQuery('DELETE FROM learning_course_certificates WHERE course_id = $1', [courseId]);
  await authQuery('DELETE FROM learning_courses WHERE id = $1', [courseId]);
});

describe('free independent learning', () => {
  it('reviews and publishes a course, saves practice progress, awards a certificate and shows it on the learner profile', async () => {
    const teacher = await authenticateTestUser('teacher');
    const teacherId = (await authQueryOne("SELECT id FROM profiles WHERE username = 'teacher'")).id;
    const target = await authQueryOne(
      `SELECT class.id AS class_id, class.grade, subject.id AS subject_id, learner.id AS learner_id, learner.user_id,
              profile.username
       FROM class_subjects assignment JOIN classes class ON class.id = assignment.class_id
       JOIN subjects subject ON subject.id = assignment.subject_id
       JOIN learners learner ON learner.class_id = class.id
       JOIN profiles profile ON profile.id = learner.user_id
       WHERE assignment.teacher_id = $1 AND profile.username <> 'learner'
       ORDER BY class.grade, subject.name, profile.username LIMIT 1`, [teacherId]
    );
    expect(target).toBeTruthy();

    const created = await teacher.post('/learning/courses').type('form').send({
      title,
      description: 'A short practice course for independent learning.',
      category: 'Mathematics',
      subject_id: target.subject_id,
      course_kind: 'enrichment',
      grade_min: String(target.grade),
      grade_max: String(target.grade),
      difficulty: 'beginner',
      duration_minutes: '15',
      certificate_enabled: 'on',
      certificate_min_percent: '60',
      lessons_json: JSON.stringify([{
        title: 'Number facts', content: 'Work through each question carefully.', estimated_minutes: 15, required: true,
        exercises: [{ prompt: 'What is 2 + 2?', type: 'multiple_choice', options: ['3', '4', '5'], acceptedAnswers: ['4'], marks: 1, explanation: 'Two and two make four.' }]
      }])
    });
    expect(created.status, created.text).toBe(302);
    const course = await authQueryOne('SELECT id, status FROM learning_courses WHERE title = $1', [title]);
    courseId = course.id;
    expect(course.status).toBe('pending_review');

    const pendingDetail = await teacher.get(`/learning/courses/${courseId}`);
    expect(pendingDetail.status).toBe(200);
    expect(pendingDetail.text).toContain('/img/course-cover.svg');
    expect(pendingDetail.text).toContain(`href="/learning/courses/${courseId}/edit">Edit course</a>`);

    const headTeacher = await authenticateTestUser('headteacher');
    expect((await headTeacher.post(`/learning/courses/${courseId}/approve`).type('form').send({})).status).toBe(302);
    expect((await authQueryOne('SELECT status FROM learning_courses WHERE id = $1', [courseId])).status).toBe('published');

    const learner = await authenticateTestUser(target.username);
    const catalogue = await learner.get('/learning/courses?category=Mathematics');
    expect(catalogue.status).toBe(200);
    expect(catalogue.text).toContain(title);
    expect(catalogue.text).not.toContain('Two and two make four.');
    expect((await learner.post(`/learning/courses/${courseId}/enroll`).type('form').send({})).status).toBe(302);
    expect((await learner.post(`/learning/courses/${courseId}/withdraw`).type('form').send({})).status).toBe(403);
    expect((await authQueryOne(
      'SELECT status FROM learning_course_enrollments WHERE course_id = $1 AND learner_id = $2',
      [courseId, target.learner_id]
    )).status).toBe('active');

    const lesson = await authQueryOne('SELECT id FROM learning_course_lessons WHERE course_id = $1', [courseId]);
    const lessonPage = await learner.get(`/learning/courses/${courseId}/lessons/${lesson.id}`);
    expect(lessonPage.status, lessonPage.text).toBe(200);
    expect(lessonPage.text).not.toContain('Two and two make four.');
    const exercise = await authQueryOne('SELECT id FROM learning_exercises WHERE lesson_id = $1', [lesson.id]);
    expect((await learner.post(`/learning/courses/${courseId}/lessons/${lesson.id}/practice`).type('form').send({
      answers_json: JSON.stringify({ [exercise.id]: '4' })
    })).status).toBe(302);
    expect((await learner.get(`/learning/courses/${courseId}/lessons/${lesson.id}`)).text).toContain('Two and two make four.');
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await learner.post(`/learning/courses/${courseId}/lessons/${lesson.id}/practice`).type('form').send({
        answers_json: JSON.stringify({ [exercise.id]: '3' })
      })).status).toBe(302);
    }
    expect((await learner.post(`/learning/courses/${courseId}/lessons/${lesson.id}/complete`).type('form').send({})).status).toBe(302);
    const teacherCourse = await teacher.get(`/learning/courses/${courseId}`);
    expect(teacherCourse.text).toContain('Strengths and reteaching needs');
    expect(teacherCourse.text).toContain('1 learner');
    const analytics = await teacher.get('/learning/analytics');
    expect(analytics.text).toContain(`href="/learning/courses/${courseId}"`);
    expect((await learner.post(`/learning/courses/${courseId}/enroll`).type('form').send({})).status).toBe(302);
    expect((await authQueryOne(
      'SELECT status FROM learning_course_enrollments WHERE course_id = $1 AND learner_id = $2',
      [courseId, target.learner_id]
    )).status).toBe('completed');

    const certificate = await authQueryOne('SELECT certificate_code FROM learning_course_certificates WHERE course_id = $1', [courseId]);
    expect(certificate?.certificate_code).toMatch(/^MRS-/);
    expect((await learner.get(`/learning/certificates/${certificate.certificate_code}`)).text).toContain(title);
    expect((await learner.get(`/learners/${target.learner_id}`)).status).toBe(200);
  });
});
