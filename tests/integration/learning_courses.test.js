import { afterAll, describe, expect, it } from 'vitest';
import { authenticateTestUser } from './auth-helper.js';
import { authQuery, authQueryOne } from '../../src/db/connection';

const title = `Independent learning ${Date.now()}`;
const developerTitle = `Developer learning ${Date.now()}`;
let courseId;
let developerCourseId;

afterAll(async () => {
  for (const id of [courseId, developerCourseId].filter(Boolean)) {
    await authQuery(
      `DELETE FROM audit_log WHERE (table_name = 'learning_courses' AND record_id = $1)
        OR (table_name = 'learning_course_enrollments' AND record_id IN
          (SELECT id FROM learning_course_enrollments WHERE course_id = $1))`, [id]
    );
    await authQuery('DELETE FROM learning_course_certificates WHERE course_id = $1', [id]);
    await authQuery('DELETE FROM learning_courses WHERE id = $1', [id]);
  }
});

describe('free independent learning', () => {
  it('lets the developer create a course for review', async () => {
    const developer = await authenticateTestUser('dev');
    const target = await authQueryOne(
      `SELECT class.grade, subject.id AS subject_id
       FROM class_subjects assignment
       JOIN classes class ON class.id = assignment.class_id
       JOIN subjects subject ON subject.id = assignment.subject_id
       WHERE class.grade BETWEEN 1 AND 9
       ORDER BY class.grade, subject.name LIMIT 1`
    );
    expect(target).toBeTruthy();
    expect((await developer.get('/learning/courses/new')).status).toBe(200);
    const created = await developer.post('/learning/courses').type('form').send({
      title: developerTitle,
      description: 'A course created by a developer for review.',
      category: 'Mathematics',
      subject_id: target.subject_id,
      grade_min: String(target.grade),
      grade_max: String(target.grade),
      difficulty: 'beginner',
      duration_minutes: '15',
      certificate_min_percent: '60',
      lessons_json: JSON.stringify([{ title: 'Introduction', content: 'A short course lesson.', estimated_minutes: 15, required: true, exercises: [] }])
    });
    expect(created.status, created.text).toBe(302);
    const savedCourse = await authQueryOne(
      `SELECT course.id, course.status, course.certificate_enabled, author.username AS author
       FROM learning_courses course JOIN profiles author ON author.id = course.author_id
       WHERE course.title = $1`,
      [developerTitle]
    );
    developerCourseId = savedCourse.id;
    expect(savedCourse).toMatchObject({
      status: 'pending_review',
      certificate_enabled: true,
      author: 'dev'
    });
  });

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
    const learningHub = await learner.get('/learning');
    expect(learningHub.status, learningHub.text).toBe(200);
    expect(learningHub.text).toContain(`href="/learning/courses/${courseId}">${title}</a>`);
    expect(learningHub.text).toContain(`aria-label="${title} progress" aria-valuenow="100"`);

    const certificate = await authQueryOne('SELECT certificate_code FROM learning_course_certificates WHERE course_id = $1', [courseId]);
    expect(certificate?.certificate_code).toMatch(/^MRS-/);
    const certificatePage = await learner.get(`/learning/certificates/${certificate.certificate_code}`);
    expect(certificatePage.text).toContain(title);
    expect(certificatePage.text).toContain(`/learning/certificates/${certificate.certificate_code}/download`);
    const certificateDownload = await learner.get(`/learning/certificates/${certificate.certificate_code}/download`);
    expect(certificateDownload.status, certificateDownload.text).toBe(200);
    expect(certificateDownload.headers['content-type']).toContain('application/pdf');
    expect(certificateDownload.headers['content-disposition']).toContain('attachment;');
    expect(certificateDownload.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await learner.get(`/learners/${target.learner_id}`)).status).toBe(200);
  });
});
