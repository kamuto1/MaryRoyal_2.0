'use strict';

const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const { metric } = require('@vercel/functions');
const { query, queryAll, queryOne, authQuery, transaction } = require('../db/connection');
const { requireAuth, requireRole, logAudit } = require('../middleware/auth');
const { createNotification, notifyUsers } = require('../lib/notifications');
const { getCurrentSchoolYear } = require('../lib/school-year');
const { gradeObjectiveQuestions, parseYoutubeVideoId } = require('../lib/learning');
const { removeLearningFiles, safeFileName, storeLearningFiles, uploadLearningFiles } = require('../lib/learning-files');
const fileStorage = require('../lib/file-storage');

const TEACHING_ROLES = ['teacher', 'senior_teacher'];
const STAFF_REVIEW_ROLES = ['developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'];
const ASSIGNMENT_AUTHOR_ROLES = [...TEACHING_ROLES, 'director'];

function measured(name, handler) {
  return async (req, res, next) => {
    const startedAt = performance.now();
    let outcome = 'error';

    try {
      const result = await handler(req, res, value => { outcome = value; });
      return result;
    } catch (error) {
      return next(error);
    } finally {
      metric(name, 1, { outcome });
      metric(`${name}.duration_ms`, performance.now() - startedAt, { outcome });
    }
  };
}

function text(value, maxLength) {
  return String(value ?? '').trim().slice(0, maxLength);
}

function parseQuestions(value) {
  if (!value) return [];
  let parsed;
  try { parsed = JSON.parse(value); }
  catch { throw new Error('Review the question list and try again.'); }
  if (!Array.isArray(parsed) || parsed.length > 100) throw new Error('An assignment can have up to 100 questions.');

  return parsed.map((item, index) => {
    const prompt = text(item.prompt, 4000);
    const type = String(item.type || 'written');
    const marks = Number(item.marks);
    const options = Array.isArray(item.options)
      ? item.options.map(option => (option && typeof option === 'object' ? { left: text(option.left, 250), right: text(option.right, 250) } : text(option, 250))).filter(option => typeof option === 'string' ? option : option.left && option.right)
      : [];
    const acceptedAnswers = Array.isArray(item.acceptedAnswers)
      ? [...new Set(item.acceptedAnswers.map(answer => {
        if (Array.isArray(answer)) return answer.map(value => text(value, 250)).filter(Boolean);
        if (answer && typeof answer === 'object') return Object.fromEntries(Object.entries(answer).map(([key, value]) => [text(key, 250), text(value, 250)]));
        return text(answer, 400);
      }).filter(answer => Array.isArray(answer) ? answer.length > 0 : typeof answer === 'object' ? Object.keys(answer).length > 0 : answer))]
      : [];
    const explanation = text(item.explanation, 4000);
    if (!prompt || !['multiple_choice', 'true_false', 'short_answer', 'fill_blank', 'multiple_response', 'matching', 'written'].includes(type)) {
      throw new Error(`Question ${index + 1} needs a prompt and a supported question type.`);
    }
    if (!Number.isFinite(marks) || marks <= 0 || marks > 100000) {
      throw new Error(`Question ${index + 1} needs a valid mark value.`);
    }
    if (type === 'multiple_choice' && (options.length < 2 || options.length > 8 || acceptedAnswers.some(answer => !options.includes(answer)))) {
      throw new Error(`Question ${index + 1} needs 2–8 choices and a correct choice from that list.`);
    }
    if (type === 'multiple_response' && (options.length < 2 || options.length > 12 || acceptedAnswers.some(answer => !Array.isArray(answer) || answer.some(value => !options.includes(value))))) {
      throw new Error(`Question ${index + 1} needs 2–12 choices and one or more correct-answer sets.`);
    }
    if (type === 'matching' && (options.length < 2 || options.length > 10 || options.some(option => typeof option !== 'object') || acceptedAnswers.some(answer => !answer || typeof answer !== 'object' || Array.isArray(answer)))) {
      throw new Error(`Question ${index + 1} needs matching pairs and a correct matching object.`);
    }
    if (type === 'true_false') {
      if (!acceptedAnswers.length) throw new Error(`Question ${index + 1} needs a correct True or False answer.`);
      if (acceptedAnswers.some(answer => !['true', 'false'].includes(answer.toLowerCase()))) {
        throw new Error(`Question ${index + 1} must use True or False as its answer.`);
      }
    }
    if (['short_answer', 'fill_blank'].includes(type) && !acceptedAnswers.length) {
      throw new Error(`Question ${index + 1} needs at least one exact accepted answer or should be set to written.`);
    }
    if (type === 'written' && acceptedAnswers.length) {
      throw new Error(`Written question ${index + 1} must be marked by a teacher.`);
    }
    return { position: index + 1, prompt, type, marks, options, acceptedAnswers, explanation };
  });
}

function parseRubric(value) {
  if (!value) return [];
  let parsed;
  try { parsed = JSON.parse(value); }
  catch { throw new Error('Review the rubric criteria and try again.'); }
  if (!Array.isArray(parsed) || parsed.length > 30) throw new Error('A rubric can have up to 30 criteria.');
  return parsed.map((item, index) => {
    const title = text(item.title, 180);
    const description = text(item.description, 2000);
    const marks = Number(item.marks);
    if (!title || !Number.isFinite(marks) || marks <= 0 || marks > 100000) {
      throw new Error(`Rubric criterion ${index + 1} needs a title and positive maximum mark.`);
    }
    return { position: index + 1, title, description, marks };
  });
}

async function getTeacherTargets(user) {
  if (user.role === 'director') {
    return queryAll(
      `SELECT DISTINCT class.id AS class_id, class.name AS class_name, class.grade,
              subject.id AS subject_id, subject.name AS subject_name
       FROM class_subjects assignment
       JOIN classes class ON class.id = assignment.class_id
       JOIN subjects subject ON subject.id = assignment.subject_id
       ORDER BY class.grade, class.name, subject.name`
    );
  }
  return queryAll(
    `SELECT DISTINCT c.id AS class_id, c.name AS class_name, c.grade,
            s.id AS subject_id, s.name AS subject_name
     FROM class_subjects assignment
     JOIN classes c ON c.id = assignment.class_id
     JOIN subjects s ON s.id = assignment.subject_id
     WHERE (assignment.teacher_id = $1 OR c.class_teacher_id = $1)
       AND (app_can_teach_subject(c.id, s.id) OR c.class_teacher_id = $1)
     ORDER BY c.grade, c.name, s.name`,
    [user.id]
  );
}

async function getCurrentTerm() {
  const row = await queryOne(
    `SELECT term FROM school_academic_terms
     WHERE starts_on <= (NOW() AT TIME ZONE 'Africa/Nairobi')::date
       AND ends_on >= (NOW() AT TIME ZONE 'Africa/Nairobi')::date
     ORDER BY school_year DESC, term DESC LIMIT 1`
  );
  return Number(row?.term || 1);
}

async function getAssignment(id) {
  return queryOne(
    `SELECT assignment.*, class.name AS class_name, class.grade, subject.name AS subject_name,
            teacher.full_name AS teacher_name, item.item_text AS outcome_text
     FROM learning_assignments assignment
     LEFT JOIN classes class ON class.id = assignment.class_id
     JOIN subjects subject ON subject.id = assignment.subject_id
     LEFT JOIN profiles teacher ON teacher.id = assignment.teacher_id
     LEFT JOIN curriculum_items item ON item.id = assignment.curriculum_item_id
     WHERE assignment.id = $1`,
    [id]
  );
}

async function teacherOwnsAssignment(id, user) {
  const assignment = await queryOne(
    `SELECT id FROM learning_assignments WHERE id = $1 AND teacher_id = $2`, [id, user.id]
  );
  return Boolean(assignment);
}

async function renderAssignmentForm(res, user, values = {}, errors = [], status = 200) {
  const [targets, year, term] = await Promise.all([
    getTeacherTargets(user),
    Promise.resolve(getCurrentSchoolYear()),
    getCurrentTerm()
  ]);
  const classTargets = [...new Map(targets.map(target => [
    target.class_id,
    { class_id: target.class_id, class_name: target.class_name, grade: target.grade }
  ])).values()];
  const selectedTarget = targets.find(item =>
    item.class_id === values.class_id && item.subject_id === values.subject_id
  );
  const grade = Number(values.grade || selectedTarget?.grade || 0);
  const subjectName = values.subject_name || selectedTarget?.subject_name;
  const outcomes = grade && subjectName
    ? await queryAll(
      `SELECT id, item_text FROM curriculum_items
       WHERE grade = $1 AND lower(subject) = lower($2) AND item_type = 'outcome'
         AND approved_at IS NOT NULL AND superseded_at IS NULL
       ORDER BY item_text`, [grade, subjectName]
    )
    : [];
  return res.status(status).render('learning/assignment-form.njk', {
    title: 'Create learning task', targets, classTargets, outcomes, year, term, values, errors
  });
}

const LEARNING_UPLOAD_TYPES = new Map([
  ['.pdf', 'application/pdf'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'], ['.webp', 'image/webp']
]);

router.use(requireAuth);

router.post('/assignments/resource-upload-token', requireRole(...ASSIGNMENT_AUTHOR_ROLES), async (req, res, next) => {
  try {
    let files;
    try { files = JSON.parse(String(req.body.files_json || '[]')); } catch { files = null; }
    if (!Array.isArray(files) || !files.length || files.length > 5) return res.status(400).json({ error: 'Choose up to 5 learning resource files.' });
    const prepared = [];
    for (const item of files) {
      const fileName = safeFileName(item.name);
      const extension = require('path').extname(fileName).toLowerCase();
      const contentType = LEARNING_UPLOAD_TYPES.get(extension);
      const size = Number(item.size);
      if (!contentType || !Number.isInteger(size) || size < 1 || size > 8 * 1024 * 1024) {
        return res.status(422).json({ error: `“${fileName}” must be a PDF, DOCX, XLSX or image file no larger than 8 MB.` });
      }
      if (item.type && item.type !== contentType) return res.status(422).json({ error: `The file type for “${fileName}” does not match its extension.` });
      const storagePath = `uploads/learning/resources/${crypto.randomUUID()}${extension}`;
      const signed = await fileStorage.createSignedUploadUrl(storagePath);
      const record = { storage_path: storagePath, file_name: fileName, content_type: contentType, size_bytes: size, created_at: new Date().toISOString() };
      prepared.push({ ...record, signed_url: signed.signedUrl });
      req.session.learningResourceUploads = req.session.learningResourceUploads || [];
      req.session.learningResourceUploads.push(record);
    }
    return res.json({ uploads: prepared });
  } catch (error) { next(error); }
});

function assignmentFlash(code) {
  return ({
    published: 'Assignment published and shared with the class and linked parents.',
    draft: 'Assignment draft saved.',
    'draft-saved': 'Your work was saved as a draft.',
    submitted: 'Your work was submitted successfully.',
    marked: 'The mark and feedback were saved to the learner’s academic profile.',
    returned: 'The work was returned to the learner for improvement.'
  })[String(code || '')] || null;
}

async function getLearningHubCourses(user) {
  if (user.role === 'learner') {
    const learner = await queryOne(
      `SELECT learner.id, class.grade
       FROM learners learner LEFT JOIN classes class ON class.id = learner.class_id
       WHERE learner.user_id = $1 AND learner.status = 'active'`,
      [user.id]
    );
    if (!learner) return {
      total: 0, totalLabel: 'available courses', emptyMessage: 'Your learner profile is not linked to a class yet.', items: []
    };

    const grade = Number(learner.grade || 3);
    const band = grade >= 1 && grade <= 3 ? [1, 3]
      : grade >= 4 && grade <= 6 ? [4, 6]
        : grade >= 7 && grade <= 9 ? [7, 9] : null;
    if (!band) return {
      total: 0, totalLabel: 'available courses', emptyMessage: 'Your class level does not have a course catalogue yet.', items: []
    };

    const courses = await queryAll(
      `WITH matched_courses AS (
         SELECT course.id, course.title, course.category, course.grade_min, course.grade_max,
                course.published_at, course.created_at,
                enrollment.id AS enrollment_id,
                COUNT(lesson.id)::int AS lesson_count,
                COUNT(progress.id) FILTER (WHERE progress.completed_at IS NOT NULL)::int AS completed_lessons
         FROM learning_courses course
         LEFT JOIN learning_course_enrollments enrollment
           ON enrollment.course_id = course.id AND enrollment.learner_id = $1 AND enrollment.status <> 'withdrawn'
         LEFT JOIN learning_course_lessons lesson ON lesson.course_id = course.id
         LEFT JOIN learning_lesson_progress progress
           ON progress.lesson_id = lesson.id AND progress.enrollment_id = enrollment.id
         WHERE course.status = 'published'
           AND course.grade_min >= $2 AND course.grade_max <= $3
         GROUP BY course.id, enrollment.id
       )
       SELECT matched_courses.*, COUNT(*) OVER()::int AS total_count,
              COUNT(*) FILTER (WHERE enrollment_id IS NOT NULL) OVER()::int AS enrolled_count
       FROM matched_courses
       ORDER BY published_at DESC NULLS LAST, created_at DESC, (enrollment_id IS NOT NULL) DESC
       LIMIT 5`,
      [learner.id, band[0], band[1]]
    );
    return {
      total: Number(courses[0]?.total_count || 0),
      totalLabel: 'available courses',
      emptyMessage: 'No published courses match your class yet.',
      secondary: { value: Number(courses[0]?.enrolled_count || 0), label: 'in progress' },
      items: courses.map(course => ({
        title: course.title,
        href: `/learning/courses/${course.id}`,
        detail: `${course.category} · Grade ${course.grade_min}${course.grade_max !== course.grade_min ? `–${course.grade_max}` : ''}`,
        progress: course.lesson_count
          ? Math.round(Number(course.completed_lessons) * 100 / Number(course.lesson_count))
          : 0,
        progressLabel: `${course.completed_lessons} of ${course.lesson_count} lessons completed`
      }))
    };
  }

  const canReviewProgress = ['developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'].includes(user.role);
  const courses = await queryAll(
    `WITH published_courses AS (
       SELECT course.id, course.author_id, course.title, course.category, course.grade_min, course.grade_max,
              course.published_at, course.created_at,
              (SELECT COUNT(*)::int FROM learning_course_enrollments enrollment
               WHERE enrollment.course_id = course.id AND enrollment.status <> 'withdrawn') AS enrolled_count,
              (SELECT COUNT(*)::int FROM learning_course_enrollments enrollment
               WHERE enrollment.course_id = course.id AND enrollment.status = 'completed') AS completed_count
       FROM learning_courses course
       WHERE course.status = 'published'
     )
     SELECT published_courses.*, COUNT(*) OVER()::int AS total_count
     FROM published_courses
     ORDER BY published_at DESC NULLS LAST, created_at DESC
     LIMIT 5`
  );
  return {
    total: Number(courses[0]?.total_count || 0),
    totalLabel: 'published courses',
    emptyMessage: 'No published courses are available yet.',
    items: courses.map(course => {
      const canViewProgress = canReviewProgress || course.author_id === user.id;
      const enrolled = Number(course.enrolled_count || 0);
      const completed = Number(course.completed_count || 0);
      return {
        title: course.title,
        href: `/learning/courses/${course.id}`,
        detail: `${course.category} · Grade ${course.grade_min}${course.grade_max !== course.grade_min ? `–${course.grade_max}` : ''}`,
        progress: canViewProgress && enrolled ? Math.round(completed * 100 / enrolled) : null,
        progressLabel: `${completed} of ${enrolled} learners completed`,
        status: canViewProgress && !enrolled ? 'No learner progress yet' : null
      };
    })
  };
}

async function getLearningHubAssignments(user) {
  const role = user.role;
  if (TEACHING_ROLES.includes(role) || role === 'director') {
    const schoolWide = role === 'director';
    const assignments = await queryAll(
      `WITH assignment_summary AS (
         SELECT assignment.id, assignment.title, assignment.assignment_type, assignment.status,
                assignment.due_at, assignment.created_at,
                class.name AS class_name, class.grade, subject.name AS subject_name,
                COUNT(DISTINCT recipient.learner_id)::int AS recipient_count,
                COUNT(DISTINCT submission.id)::int AS submission_count,
                COUNT(DISTINCT submission.id) FILTER (WHERE submission.status = 'awaiting_marking')::int AS marking_count
         FROM learning_assignments assignment
         LEFT JOIN classes class ON class.id = assignment.class_id
         JOIN subjects subject ON subject.id = assignment.subject_id
         LEFT JOIN learning_assignment_recipients recipient ON recipient.assignment_id = assignment.id
         LEFT JOIN learning_submissions submission
           ON submission.assignment_id = assignment.id AND submission.learner_id = recipient.learner_id
         WHERE ($2::boolean OR assignment.teacher_id = $1)
         GROUP BY assignment.id, class.name, class.grade, subject.name
       )
       SELECT assignment_summary.*, COUNT(*) OVER()::int AS total_count
       FROM assignment_summary
       ORDER BY created_at DESC, due_at NULLS LAST
       LIMIT 5`,
      [user.id, schoolWide]
    );
    return {
      total: Number(assignments[0]?.total_count || 0),
      totalLabel: 'assignments',
      emptyMessage: 'No assignments have been created for these classes yet.',
      items: assignments.map(assignment => {
        const recipients = Number(assignment.recipient_count);
        const submitted = Number(assignment.submission_count);
        return {
          title: assignment.title,
          href: `/learning/assignments/${assignment.id}`,
          detail: `${assignment.class_name || 'Class'} · ${assignment.subject_name} · ${submitted} of ${recipients} submitted`,
          dueAt: assignment.due_at,
          progress: recipients ? Math.min(100, Math.round(submitted * 100 / recipients)) : 0,
          progressLabel: `${submitted} of ${recipients} learners submitted`,
          status: assignment.status === 'published' ? `${assignment.marking_count} awaiting marking` : assignment.status
        };
      })
    };
  }

  if (role === 'learner') {
    const learner = await queryOne(
      'SELECT id FROM learners WHERE user_id = $1 AND status = $2',
      [user.id, 'active']
    );
    if (!learner) return {
      total: 0, totalLabel: 'assignments', emptyMessage: 'Your learner profile is not linked to an account yet.', items: []
    };
    const assignments = await queryAll(
      `SELECT assignment.id, assignment.title, assignment.assignment_type, assignment.due_at,
              COALESCE(submission.status, recipient.status) AS work_status,
              COUNT(*) OVER()::int AS total_count
       FROM learning_assignment_recipients recipient
       JOIN learning_assignments assignment ON assignment.id = recipient.assignment_id
       LEFT JOIN learning_submissions submission
         ON submission.assignment_id = assignment.id AND submission.learner_id = recipient.learner_id
       WHERE recipient.learner_id = $1 AND assignment.status = 'published'
       ORDER BY assignment.published_at DESC NULLS LAST, assignment.due_at NULLS LAST
       LIMIT 5`,
      [learner.id]
    );
    return {
      total: Number(assignments[0]?.total_count || 0),
      totalLabel: 'assigned tasks',
      emptyMessage: 'Your teacher has not assigned any classwork or homework yet.',
      items: assignments.map(assignment => ({
        title: assignment.title,
        href: `/learning/assignments/${assignment.id}`,
        detail: assignment.assignment_type.replace('_', ' '),
        dueAt: assignment.due_at,
        status: String(assignment.work_status || 'assigned').replace('_', ' ')
      }))
    };
  }

  const assignments = await queryAll(
    `SELECT assignment.id, assignment.title, assignment.assignment_type, assignment.due_at,
            learner.full_name AS learner_name, COALESCE(submission.status, recipient.status) AS work_status,
            COUNT(*) OVER()::int AS total_count
     FROM guardians guardian
     JOIN learner_guardians link ON link.guardian_id = guardian.id
     JOIN learners learner ON learner.id = link.learner_id AND learner.status = 'active'
     JOIN learning_assignment_recipients recipient ON recipient.learner_id = learner.id
     JOIN learning_assignments assignment
       ON assignment.id = recipient.assignment_id AND assignment.status = 'published'
     LEFT JOIN learning_submissions submission
       ON submission.assignment_id = assignment.id AND submission.learner_id = learner.id
     WHERE guardian.user_id = $1
     ORDER BY assignment.published_at DESC NULLS LAST, assignment.due_at NULLS LAST, learner.full_name
     LIMIT 5`,
    [user.id]
  );
  return {
    total: Number(assignments[0]?.total_count || 0),
    totalLabel: 'child assignments',
    emptyMessage: 'No classwork or homework is available for your linked learners yet.',
    items: assignments.map(assignment => ({
      title: assignment.title,
      href: `/learning/assignments/${assignment.id}`,
      detail: `${assignment.learner_name} · ${assignment.assignment_type.replace('_', ' ')}`,
      dueAt: assignment.due_at,
      status: String(assignment.work_status || 'assigned').replace('_', ' ')
    }))
  };
}

async function getLearningHubLiveClasses(user) {
  const learner = user.role === 'learner';
  const leadership = ['developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'].includes(user.role);
  const params = [];
  let scope = '';
  if (learner) {
    params.push(user.id);
    scope = `AND meeting.status = 'live'
      AND meeting.started_at > NOW() - INTERVAL '4 hours'
      AND classroom.id = (
        SELECT learner.class_id FROM learners learner
        WHERE learner.user_id = $1 AND learner.status = 'active'
      )`;
  } else {
    params.push(user.id, leadership);
    scope = `AND meeting.started_at > NOW() - INTERVAL '7 days'
      AND ($2::boolean OR meeting.teacher_id = $1 OR EXISTS (
        SELECT 1 FROM class_subjects assignment
        JOIN classes assigned_class ON assigned_class.id = assignment.class_id
        WHERE assignment.class_id = meeting.class_id
          AND assignment.subject_id = meeting.subject_id
          AND (assignment.teacher_id = $1 OR assigned_class.class_teacher_id = $1)
      ))`;
  }
  const meetings = await queryAll(
    `SELECT meeting.id, meeting.title, meeting.status, meeting.started_at,
            classroom.name AS class_name, classroom.grade, subject.name AS subject_name,
            COUNT(*) OVER()::int AS total_count,
            COUNT(*) FILTER (WHERE meeting.status = 'live') OVER()::int AS live_count
     FROM live_classrooms meeting
     JOIN classes classroom ON classroom.id = meeting.class_id
     JOIN subjects subject ON subject.id = meeting.subject_id
     WHERE TRUE ${scope}
     ORDER BY (meeting.status = 'live') DESC, meeting.started_at DESC
     LIMIT 5`,
    params
  );
  return {
    total: Number(meetings[0]?.live_count || 0),
    totalLabel: 'live now',
    emptyMessage: learner ? 'Your teacher has not started a live lesson for your class yet.' : 'No live classes or recent lessons to show.',
    secondary: { value: Number(meetings[0]?.total_count || 0), label: 'recent lessons' },
    items: meetings.map(meeting => ({
      title: meeting.title,
      href: meeting.status === 'live' ? `/learning/live/${meeting.id}` : null,
      detail: `${meeting.class_name} · Grade ${meeting.grade} · ${meeting.subject_name}`,
      status: meeting.status === 'live' ? 'Live now' : 'Ended'
    }))
  };
}

router.get('/', measured('learning.hub.loaded', async (req, res, setOutcome) => {
  const role = req.session.user.role;
  const modules = [];
  const canManageCourses = ['teacher', 'senior_teacher', 'head_teacher', 'deputy', 'director', 'developer'].includes(role);
  const canViewAssignments = ['teacher', 'senior_teacher', 'learner', 'parent', 'director'].includes(role);
  const canJoinLiveClasses = ['teacher', 'senior_teacher', 'head_teacher', 'deputy', 'director', 'developer', 'learner'].includes(role);

  if (role === 'learner' || canManageCourses) {
    modules.push({
      href: role === 'learner' ? '/learning/courses' : '/learning/courses/manage',
      icon: 'curriculum',
      title: 'Courses',
      description: role === 'learner'
        ? 'Explore courses for your class and track your learning progress.'
        : 'Browse published courses and review learner progress.',
      action: role === 'learner' ? 'Explore courses' : 'Open courses'
    });
  }
  if (canViewAssignments) {
    modules.push({
      href: '/learning/assignments',
      icon: 'book',
      title: 'Assignments & homework',
      description: role === 'teacher' || role === 'senior_teacher'
        ? 'Follow assignment submissions and marking progress.'
        : 'See assigned work, submission status and due dates.',
      action: role === 'teacher' || role === 'senior_teacher' ? 'Manage assignments' : 'View assignments'
    });
  }
  if (canJoinLiveClasses) {
    modules.push({
      href: '/learning/live',
      icon: 'video',
      title: 'Live classes',
      description: role === 'learner'
        ? 'See live lessons for your class and join from here.'
        : 'See active live lessons and recent classroom activity.',
      action: role === 'learner' ? 'Join a lesson' : 'Open live classes'
    });
  }

  if (!modules.length) {
    setOutcome('forbidden');
    return res.status(403).render('error.njk', {
      title: 'E-learning',
      code: 403,
      message: 'E-learning is not available for this account.'
    });
  }

  const summaries = await Promise.all([
    modules.some(module => module.title === 'Courses') ? getLearningHubCourses(req.session.user) : null,
    modules.some(module => module.title === 'Assignments & homework') ? getLearningHubAssignments(req.session.user) : null,
    modules.some(module => module.title === 'Live classes') ? getLearningHubLiveClasses(req.session.user) : null
  ]);
  const byTitle = new Map([
    ['Courses', summaries[0]],
    ['Assignments & homework', summaries[1]],
    ['Live classes', summaries[2]]
  ]);
  modules.forEach(module => Object.assign(module, byTitle.get(module.title)));

  setOutcome('success');
  return res.render('learning/index.njk', { title: 'E-learning', modules });
}));

router.get('/assignments', async (req, res, next) => {
  try {
    const role = req.session.user.role;
    if (TEACHING_ROLES.includes(role) || role === 'director') {
      const schoolWide = role === 'director';
      const assignments = await queryAll(
        `SELECT assignment.id, assignment.title, assignment.assignment_type, assignment.status,
                assignment.due_at, assignment.published_at, assignment.academic_year, assignment.term,
                class.name AS class_name, class.grade, subject.name AS subject_name,
                COUNT(DISTINCT recipient.learner_id)::int AS recipient_count,
                COUNT(DISTINCT submission.id)::int AS submission_count,
                COUNT(DISTINCT submission.id) FILTER (WHERE submission.status = 'awaiting_marking')::int AS marking_count
         FROM learning_assignments assignment
         LEFT JOIN classes class ON class.id = assignment.class_id
         JOIN subjects subject ON subject.id = assignment.subject_id
         LEFT JOIN learning_assignment_recipients recipient ON recipient.assignment_id = assignment.id
         LEFT JOIN learning_submissions submission ON submission.assignment_id = assignment.id
           AND submission.learner_id = recipient.learner_id
         WHERE ($2::boolean OR assignment.teacher_id = $1)
         GROUP BY assignment.id, class.name, class.grade, subject.name
         ORDER BY CASE WHEN assignment.status = 'draft' THEN 0 ELSE 1 END,
                  assignment.due_at NULLS LAST, assignment.created_at DESC`, [req.session.user.id, schoolWide]
      );
      return res.render('learning/assignments.njk', {
        title: 'Assignments and homework', assignments, role,
        canCreate: true, flash_success: assignmentFlash(req.query.success), flash_error: req.query.error
      });
    }

    if (role === 'learner') {
      const learner = await queryOne(
        `SELECT id FROM learners WHERE user_id = $1 AND status = 'active'`, [req.session.user.id]
      );
      if (!learner) return res.status(404).render('error.njk', {
        title: 'Learner account not linked', code: 404,
        message: 'Ask the school office to link this account to a learner profile.'
      });
      const assignments = await queryAll(
        `SELECT assignment.id, assignment.title, assignment.assignment_type, assignment.due_at,
                assignment.academic_year, assignment.term, subject.name AS subject_name,
                teacher.full_name AS teacher_name, recipient.status AS recipient_status,
                submission.status AS submission_status, result.score, result.max_marks,
                result.percentage, item.item_text AS outcome_text
         FROM learning_assignment_recipients recipient
         JOIN learning_assignments assignment ON assignment.id = recipient.assignment_id
         JOIN subjects subject ON subject.id = assignment.subject_id
         LEFT JOIN profiles teacher ON teacher.id = assignment.teacher_id
         LEFT JOIN learning_submissions submission
           ON submission.assignment_id = assignment.id AND submission.learner_id = recipient.learner_id
         LEFT JOIN LATERAL (
           SELECT score, max_marks, percentage FROM learning_assignment_results
           WHERE submission_id = submission.id ORDER BY version DESC LIMIT 1
         ) result ON TRUE
         LEFT JOIN curriculum_items item ON item.id = assignment.curriculum_item_id
         WHERE recipient.learner_id = $1 AND assignment.status = 'published'
         ORDER BY assignment.due_at NULLS LAST, assignment.published_at DESC`, [learner.id]
      );
      return res.render('learning/assignments.njk', {
        title: 'My assignments', assignments, role, learner,
        canCreate: false, flash_success: assignmentFlash(req.query.success), flash_error: req.query.error
      });
    }

    if (role === 'parent') {
      const assignments = await queryAll(
        `SELECT assignment.id, assignment.title, assignment.assignment_type, assignment.due_at,
                assignment.academic_year, assignment.term, subject.name AS subject_name,
                teacher.full_name AS teacher_name, class.name AS class_name, class.grade,
                learner.id AS learner_id, learner.full_name AS learner_name,
                recipient.status AS recipient_status, submission.status AS submission_status,
                result.score, result.max_marks, result.percentage, item.item_text AS outcome_text
         FROM guardians guardian
         JOIN learner_guardians link ON link.guardian_id = guardian.id
         JOIN learners learner ON learner.id = link.learner_id AND learner.status = 'active'
         JOIN learning_assignment_recipients recipient ON recipient.learner_id = learner.id
         JOIN learning_assignments assignment ON assignment.id = recipient.assignment_id AND assignment.status = 'published'
         LEFT JOIN classes class ON class.id = assignment.class_id
         JOIN subjects subject ON subject.id = assignment.subject_id
         LEFT JOIN profiles teacher ON teacher.id = assignment.teacher_id
         LEFT JOIN learning_submissions submission ON submission.assignment_id = assignment.id AND submission.learner_id = learner.id
         LEFT JOIN LATERAL (SELECT score, max_marks, percentage FROM learning_assignment_results
           WHERE submission_id = submission.id ORDER BY version DESC LIMIT 1) result ON TRUE
         LEFT JOIN curriculum_items item ON item.id = assignment.curriculum_item_id
         WHERE guardian.user_id = $1
         ORDER BY assignment.due_at NULLS LAST, assignment.published_at DESC, learner.full_name`, [req.session.user.id]
      );
      return res.render('learning/assignments.njk', {
        title: 'My child’s assignments', assignments, role,
        canCreate: false, flash_success: assignmentFlash(req.query.success), flash_error: req.query.error
      });
    }

    return res.status(403).render('error.njk', {
      title: 'Learning tasks', code: 403,
      message: 'Learning tasks are available to learners and their teaching staff.'
    });
  } catch (error) { next(error); }
});

router.get('/assignments/new', requireRole(...ASSIGNMENT_AUTHOR_ROLES), async (req, res, next) => {
  try {
    const targets = await getTeacherTargets(req.session.user);
    if (!targets.length) return res.render('learning/assignments.njk', {
      title: 'Assignments and homework', assignments: [], role: req.session.user.role,
      canCreate: false, flash_error: 'No class and subject assignments are linked to your account yet.'
    });
    return renderAssignmentForm(res, req.session.user);
  } catch (error) { next(error); }
});

router.get('/assignments/outcomes', requireRole(...ASSIGNMENT_AUTHOR_ROLES), async (req, res, next) => {
  try {
    const targets = await getTeacherTargets(req.session.user);
    const target = targets.find(item =>
      item.class_id === req.query.class_id && item.subject_id === req.query.subject_id
    );
    if (!target) return res.status(403).json({ error: 'Choose a class and subject from your teaching assignments.' });
    const outcomes = await queryAll(
      `SELECT id, item_text
       FROM curriculum_items
       WHERE grade = $1 AND lower(subject) = lower($2) AND item_type = 'outcome'
         AND approved_at IS NOT NULL AND superseded_at IS NULL
       ORDER BY item_text`,
      [target.grade, target.subject_name]
    );
    return res.json({ outcomes });
  } catch (error) { next(error); }
});

router.get('/question-bank', requireRole(...ASSIGNMENT_AUTHOR_ROLES), async (req, res, next) => {
  try {
    const subjectId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(req.query.subject_id || ''))
      ? req.query.subject_id
      : null;
    const parsedGrade = Number(req.query.grade);
    const grade = Number.isInteger(parsedGrade) && parsedGrade >= 1 && parsedGrade <= 9 ? parsedGrade : null;
    const [targets, items] = await Promise.all([
      getTeacherTargets(req.session.user),
      queryAll(
        `SELECT item.id, item.subject_id, subject.name AS subject_name, item.grade, item.topic,
                item.prompt, item.question_type, item.options, item.marks, item.accepted_answers, item.explanation,
                item.created_at
         FROM learning_question_bank_items item JOIN subjects subject ON subject.id = item.subject_id
         WHERE item.teacher_id = $1 AND ($2::uuid IS NULL OR item.subject_id = $2)
           AND ($3::integer IS NULL OR item.grade = $3)
         ORDER BY item.updated_at DESC LIMIT 250`,
        [req.session.user.id, subjectId, grade]
      )
    ]);
    const subjectGrades = [...new Map(targets.map(target => [
      `${target.subject_id}:${target.grade}`,
      { subject_id: target.subject_id, subject_name: target.subject_name, grade: target.grade }
    ])).values()];
    return res.render('learning/question-bank.njk', {
      title: 'My question bank', targets, subjectGrades, items,
      filter: { ...req.query, subject_id: subjectId, grade, subject_grade: subjectId && grade ? `${subjectId}:${grade}` : req.query.subject_grade },
      flash_success: req.query.success, flash_error: req.query.error
    });
  } catch (error) { next(error); }
});

router.get('/question-bank/items', requireRole(...ASSIGNMENT_AUTHOR_ROLES), async (req, res, next) => {
  try {
    const { subject_id: subjectId, class_id: classId } = req.query;
    const target = await queryOne(
      `SELECT 1 FROM class_subjects assignment JOIN classes class ON class.id = assignment.class_id
       WHERE assignment.class_id = $1 AND assignment.subject_id = $2
        AND ($4::boolean OR ((assignment.teacher_id = $3 OR class.class_teacher_id = $3)
          AND app_can_teach_subject(class.id, assignment.subject_id)))`,
      [classId, subjectId, req.session.user.id, req.session.user.role === 'director']
    );
    if (!target) return res.sendStatus(403);
    const items = await queryAll(
      `SELECT id, prompt, question_type AS type, options, marks, accepted_answers AS "acceptedAnswers", explanation
       FROM learning_question_bank_items
       WHERE teacher_id = $1 AND subject_id = $2
         AND grade = (SELECT grade FROM classes WHERE id = $3)
       ORDER BY topic, created_at DESC LIMIT 100`,
      [req.session.user.id, subjectId, classId]
    );
    return res.json({ items });
  } catch (error) { next(error); }
});

router.post('/question-bank', requireRole(...ASSIGNMENT_AUTHOR_ROLES), async (req, res, next) => {
  try {
    const [subjectId, gradeRaw] = String(req.body.subject_grade || '').split(':');
    const grade = Number(gradeRaw);
    const target = (await getTeacherTargets(req.session.user)).some(item =>
      item.subject_id === subjectId && Number(item.grade) === grade
    );
    if (!target) return res.status(403).render('error.njk', {
      title: 'Subject unavailable', code: 403, message: 'Choose a subject and grade you teach.'
    });
    const rawQuestion = {
      prompt: req.body.prompt, type: req.body.question_type,
      options: String(req.body.options || '').split(/\r?\n/).map(value => text(value, 250)).filter(Boolean),
      acceptedAnswers: String(req.body.accepted_answers || '').split(/\r?\n/).map(value => text(value, 400)).filter(Boolean),
      marks: req.body.marks
    };
    const question = parseQuestions(JSON.stringify([rawQuestion]))[0];
    const item = await queryOne(
      `INSERT INTO learning_question_bank_items
        (teacher_id, subject_id, grade, topic, prompt, question_type, options, marks, accepted_answers, explanation)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::jsonb,$10) RETURNING id`,
      [req.session.user.id, subjectId, grade, text(req.body.topic, 180), question.prompt,
        question.type, JSON.stringify(question.options), question.marks,
        JSON.stringify(question.acceptedAnswers), text(req.body.explanation, 4000)]
    );
    await logAudit(req.session.user.id, 'CREATE_LEARNING_QUESTION_BANK_ITEM', 'learning_question_bank_items', item.id,
      null, { subject_id: subjectId, grade, question_type: question.type });
    return res.redirect(`/learning/question-bank?success=saved&subject_id=${encodeURIComponent(subjectId)}&grade=${grade}`);
  } catch (error) {
    if (error instanceof SyntaxError || /question|answer|mark/i.test(error.message)) {
      const [targets, items] = await Promise.all([
        getTeacherTargets(req.session.user),
        queryAll(
          `SELECT item.id, item.subject_id, subject.name AS subject_name, item.grade, item.topic, item.prompt,
                  item.question_type, item.options, item.marks, item.accepted_answers, item.explanation, item.created_at
           FROM learning_question_bank_items item JOIN subjects subject ON subject.id = item.subject_id
           WHERE item.teacher_id = $1 ORDER BY item.updated_at DESC LIMIT 250`, [req.session.user.id]
        )
      ]);
      const subjectGrades = [...new Map(targets.map(target => [
        `${target.subject_id}:${target.grade}`,
        { subject_id: target.subject_id, subject_name: target.subject_name, grade: target.grade }
      ])).values()];
      return res.status(422).render('learning/question-bank.njk', {
        title: 'My question bank', targets, subjectGrades, items, filter: req.body,
        errors: [error.message]
      });
    }
    return next(error);
  }
});

router.post('/question-bank/:id/delete', requireRole(...ASSIGNMENT_AUTHOR_ROLES), async (req, res, next) => {
  try {
    const deleted = await queryOne(
      `DELETE FROM learning_question_bank_items WHERE id = $1 AND teacher_id = $2 RETURNING id`,
      [req.params.id, req.session.user.id]
    );
    if (!deleted) return res.sendStatus(404);
    await logAudit(req.session.user.id, 'DELETE_LEARNING_QUESTION_BANK_ITEM', 'learning_question_bank_items', deleted.id, null, null);
    return res.redirect('/learning/question-bank?success=deleted');
  } catch (error) { next(error); }
});

router.get('/analytics', requireRole(...TEACHING_ROLES, ...STAFF_REVIEW_ROLES), async (req, res, next) => {
  try {
    const schoolWide = STAFF_REVIEW_ROLES.includes(req.session.user.role);
    const [assignments, courses] = await Promise.all([
      queryAll(
        `SELECT class.name AS class_name, class.grade, subject.name AS subject_name,
                COUNT(DISTINCT assignment.id)::int AS assignment_count,
                COUNT(DISTINCT recipient.learner_id)::int AS assigned_learners,
                COUNT(DISTINCT submission.id) FILTER (WHERE submission.submitted_at IS NOT NULL)::int AS submissions,
                COUNT(DISTINCT submission.id) FILTER (WHERE submission.status = 'awaiting_marking')::int AS awaiting_marking,
                COUNT(DISTINCT submission.id) FILTER (WHERE latest.score IS NOT NULL)::int AS marked_submissions,
                ROUND(AVG(latest.percentage), 1) AS average_percentage
         FROM learning_assignments assignment
         JOIN classes class ON class.id = assignment.class_id
         JOIN subjects subject ON subject.id = assignment.subject_id
         LEFT JOIN learning_assignment_recipients recipient ON recipient.assignment_id = assignment.id
         LEFT JOIN learning_submissions submission
           ON submission.assignment_id = assignment.id AND submission.learner_id = recipient.learner_id
         LEFT JOIN LATERAL (
           SELECT result.score, result.percentage FROM learning_assignment_results result
           WHERE result.submission_id = submission.id ORDER BY result.version DESC LIMIT 1
         ) latest ON TRUE
         WHERE ($1::boolean OR assignment.teacher_id = $2)
         GROUP BY class.name, class.grade, subject.name
         ORDER BY class.grade, class.name, subject.name`,
        [schoolWide, req.session.user.id]
      ),
      queryAll(
        `SELECT course.id, course.title, course.category, course.status, subject.name AS subject_name,
                COALESCE(enrollment.active_count, 0)::int AS active_learners,
                COALESCE(enrollment.completed_count, 0)::int AS completed_learners,
                COALESCE(practice.attempt_count, 0)::int AS practice_attempts,
                practice.average_percentage
         FROM learning_courses course
         LEFT JOIN subjects subject ON subject.id = course.subject_id
         LEFT JOIN LATERAL (
           SELECT COUNT(*) FILTER (WHERE status = 'active') AS active_count,
                  COUNT(*) FILTER (WHERE status = 'completed') AS completed_count
           FROM learning_course_enrollments WHERE course_id = course.id
         ) enrollment ON TRUE
         LEFT JOIN LATERAL (
           SELECT COUNT(attempt.id) AS attempt_count, ROUND(AVG(attempt.percentage), 1) AS average_percentage
           FROM learning_course_lessons lesson
           LEFT JOIN learning_exercise_attempts attempt ON attempt.lesson_id = lesson.id
           WHERE lesson.course_id = course.id
         ) practice ON TRUE
         WHERE ($1::boolean OR course.author_id = $2)
         ORDER BY course.updated_at DESC LIMIT 100`,
        [schoolWide, req.session.user.id]
      )
    ]);
    const summary = assignments.reduce((total, row) => ({
      assignments: total.assignments + Number(row.assignment_count),
      assigned: total.assigned + Number(row.assigned_learners),
      submitted: total.submitted + Number(row.submissions),
      awaiting: total.awaiting + Number(row.awaiting_marking),
      marked: total.marked + Number(row.marked_submissions)
    }), { assignments: 0, assigned: 0, submitted: 0, awaiting: 0, marked: 0 });
    return res.render('learning/analytics.njk', {
      title: schoolWide ? 'School learning analytics' : 'My learning analytics',
      assignments, courses, summary, schoolWide
    });
  } catch (error) { next(error); }
});

router.post('/assignments', requireRole(...ASSIGNMENT_AUTHOR_ROLES), uploadLearningFiles.array('resources', 5),
  measured('learning.assignments.created', async (req, res, setOutcome) => {
  const uploadedFiles = [];
  try {
    const title = text(req.body.title, 180);
    const instructions = text(req.body.instructions, 12000);
    const classId = text(req.body.class_id, 40);
    const subjectId = text(req.body.subject_id, 40);
    const type = ['homework', 'classwork', 'project', 'revision', 'assessment'].includes(req.body.assignment_type)
      ? req.body.assignment_type : 'homework';
    const academicYear = getCurrentSchoolYear();
    const term = await getCurrentTerm();
    const maxMarks = Number(req.body.max_marks);
    const curriculumItemId = text(req.body.curriculum_item_id, 40) || null;
    const youtubeVideoId = req.body.youtube_url ? parseYoutubeVideoId(req.body.youtube_url) : null;
    const youtubeReviewed = req.body.youtube_reviewed === 'on';
    const publish = req.body.publish === 'publish';
    const resultsRelease = req.body.results_release === 'immediate' ? 'immediate' : 'after_review';
    const dueInput = text(req.body.due_at, 40);
    const dueAt = dueInput ? new Date(dueInput) : null;
    const errors = [];
    let resourcePaths = [];
    let directResources = [];
    try { resourcePaths = JSON.parse(String(req.body.resource_upload_paths || '[]')); }
    catch { errors.push('The uploaded resource list is invalid. Please select the files again.'); }
    if (!Array.isArray(resourcePaths) || resourcePaths.length > 5) {
      resourcePaths = [];
      errors.push('Attach up to 5 resource files.');
    }

    if (title.length < 3) errors.push('Use a title of at least 3 characters.');
    if (!instructions) errors.push('Add instructions for the learners.');
    if (!classId || !subjectId) errors.push('Choose a class and subject you teach.');
    if (!Number.isFinite(maxMarks) || maxMarks <= 0 || maxMarks > 100000) errors.push('Enter a positive maximum mark.');
    if (dueInput && (!dueAt || Number.isNaN(dueAt.getTime()))) errors.push('Enter a valid due date and time.');
    if (req.body.youtube_url && !youtubeVideoId) errors.push('Use a valid YouTube watch, Shorts, or short link.');
    if (youtubeVideoId && publish && !youtubeReviewed) errors.push('Preview the video and confirm it is appropriate for your learners before publishing.');

    let questions = [];
    try { questions = parseQuestions(req.body.questions_json); }
    catch (error) { errors.push(error.message); }
    const rubric = [];
    const totalQuestionMarks = questions.reduce((sum, item) => sum + item.marks, 0);
    const totalRubricMarks = rubric.reduce((sum, item) => sum + item.marks, 0);
    const autoMark = req.body.auto_mark === 'on';
    if (questions.length && Math.abs(totalQuestionMarks - maxMarks) > 0.01) {
      errors.push(`Question marks total ${totalQuestionMarks}; set maximum marks to the same total.`);
    }
    if (autoMark && (!questions.length || questions.some(question => question.type === 'written'))) {
      errors.push('Automatic marking needs objective questions with exact accepted answers. Set written work to teacher marking.');
    }
    if (autoMark && questions.some(question => !question.acceptedAnswers.length)) {
      errors.push('Add accepted answers to every question that will be marked automatically.');
    }
    if (rubric.length && Math.abs(totalRubricMarks - maxMarks) > 0.01) {
      errors.push(`Rubric criteria total ${totalRubricMarks}; set maximum marks to the same total.`);
    }
    if (autoMark && rubric.length) errors.push('Choose either automatic marking or a teacher rubric for this assignment.');

    const issuedUploads = req.session.learningResourceUploads || [];
    const discardResourcePaths = new Set();
    if (new Set(resourcePaths).size !== resourcePaths.length) errors.push('The uploaded resource list contains a duplicate file.');
    for (const storagePath of resourcePaths) {
      const uploaded = issuedUploads.find(item => item.storage_path === storagePath);
      if (!uploaded) { discardResourcePaths.add(storagePath); errors.push('One of the selected resources has expired. Select it again and retry.'); continue; }
      try {
        const object = await fileStorage.downloadPath(storagePath);
        if (!object) { discardResourcePaths.add(storagePath); errors.push(`The upload for “${uploaded.file_name}” did not finish. Select it again and retry.`); continue; }
        const detectedType = await require('../lib/learning-files').detectContentType({
          originalname: uploaded.file_name, size: uploaded.size_bytes, buffer: object.buffer
        });
        if (detectedType !== uploaded.content_type || object.contentType !== uploaded.content_type) {
          errors.push(`The file “${uploaded.file_name}” does not match its declared file type.`);
          discardResourcePaths.add(storagePath);
          await fileStorage.remove(storagePath);
          continue;
        }
        directResources.push({ ...uploaded, uploaded_by: req.session.user.id, file_role: 'assignment_resource' });
      } catch (error) {
        discardResourcePaths.add(storagePath);
        errors.push(error.message || `Could not verify “${uploaded.file_name}”.`);
        await fileStorage.remove(storagePath).catch(() => {});
      }
    }
    if (discardResourcePaths.size) {
      resourcePaths = resourcePaths.filter(path => !discardResourcePaths.has(path));
      req.session.learningResourceUploads = issuedUploads.filter(item => !discardResourcePaths.has(item.storage_path));
    }
    if (directResources.length + (req.files || []).length > 5) errors.push('Attach up to 5 resource files in total.');

    const target = classId && subjectId
      ? await queryOne(
        `SELECT class.id, class.grade, subject.name AS subject_name
         FROM classes class JOIN subjects subject ON subject.id = $2
         JOIN class_subjects assignment ON assignment.class_id = class.id AND assignment.subject_id = subject.id
         WHERE class.id = $1
           AND ($4::boolean OR ((assignment.teacher_id = $3 OR class.class_teacher_id = $3)
             AND app_can_teach_subject(class.id, subject.id)))`,
        [classId, subjectId, req.session.user.id, req.session.user.role === 'director']
      )
      : null;
    if (classId && subjectId && !target) errors.push('That class and subject are outside your teaching assignments.');

    let outcome = null;
    if (curriculumItemId && target) {
      outcome = await queryOne(
        `SELECT id FROM curriculum_items
         WHERE id = $1 AND grade = $2 AND lower(subject) = lower($3)
           AND item_type = 'outcome' AND approved_at IS NOT NULL AND superseded_at IS NULL`,
        [curriculumItemId, target.grade, target.subject_name]
      );
      if (!outcome) errors.push('Choose an approved learning outcome for this class and subject.');
    }

    const values = {
      ...req.body, title, instructions, class_id: classId, subject_id: subjectId,
      assignment_type: type, academic_year: academicYear, term, max_marks: maxMarks,
      curriculum_item_id: curriculumItemId, youtube_url: text(req.body.youtube_url, 500),
      due_at: dueInput, auto_mark: autoMark, resource_upload_paths: JSON.stringify(resourcePaths)
    };
    if (errors.length) return renderAssignmentForm(res, req.session.user, values, errors, 422);

    const result = await transaction(async client => {
      const inserted = await client.query(
        `INSERT INTO learning_assignments
          (teacher_id, class_id, subject_id, curriculum_item_id, title, instructions,
           assignment_type, academic_year, term, max_marks, due_at, youtube_video_id,
           auto_mark, results_release, status, published_at, youtube_reviewed_by, youtube_reviewed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'draft',NULL,$15,
                 CASE WHEN $15::uuid IS NOT NULL THEN NOW() ELSE NULL END)
         RETURNING id`,
        [req.session.user.id, classId, subjectId, curriculumItemId, title, instructions,
          type, academicYear, term, maxMarks, dueAt, youtubeVideoId, autoMark,
          resultsRelease, youtubeVideoId && youtubeReviewed ? req.session.user.id : null]
      );
      const assignmentId = inserted.rows[0].id;

      const resources = directResources.map(file => ({ ...file, assignment_id: assignmentId }));
      const multipartResources = await storeLearningFiles(req.files, {
        assignmentId, userId: req.session.user.id, role: 'assignment_resource'
      });
      resources.push(...multipartResources);
      uploadedFiles.push(...resources);
      for (const file of resources) {
        await client.query(
          `INSERT INTO learning_files
            (assignment_id, uploaded_by, file_role, storage_path, file_name, content_type, size_bytes, expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,CASE WHEN $8 THEN NOW() + INTERVAL '7 days' ELSE NULL END)`,
          [file.assignment_id, file.uploaded_by, file.file_role, file.storage_path,
            file.file_name, file.content_type, file.size_bytes, file.content_type.startsWith('image/')]
        );
      }

      for (const question of questions) {
        const insertedQuestion = await client.query(
          `INSERT INTO learning_assignment_questions
            (assignment_id, position, prompt, question_type, options, marks)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6) RETURNING id`,
          [assignmentId, question.position, question.prompt, question.type,
            JSON.stringify(question.options), question.marks]
        );
        if (question.acceptedAnswers.length) {
          await client.query(
            `INSERT INTO learning_assignment_answer_keys (question_id, accepted_answers, explanation)
             VALUES ($1,$2::jsonb,$3)`,
            [insertedQuestion.rows[0].id, JSON.stringify(question.acceptedAnswers), question.explanation]
          );
        }
      }

      for (const criterion of rubric) {
        await client.query(
          `INSERT INTO learning_assignment_rubric_criteria (assignment_id, position, title, description, max_marks)
           VALUES ($1,$2,$3,$4,$5)`,
          [assignmentId, criterion.position, criterion.title, criterion.description, criterion.marks]
        );
      }

      if (req.body.save_to_bank === 'on') {
        for (const question of questions) {
          await client.query(
            `INSERT INTO learning_question_bank_items
              (teacher_id, subject_id, grade, topic, prompt, question_type, options, marks, accepted_answers, explanation)
             VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::jsonb,$10)`,
            [req.session.user.id, subjectId, target.grade, title, question.prompt, question.type,
              JSON.stringify(question.options), question.marks, JSON.stringify(question.acceptedAnswers), question.explanation]
          );
        }
      }

      if (publish) {
        await client.query(
          `UPDATE learning_assignments SET status = 'published', published_at = NOW(), updated_at = NOW()
           WHERE id = $1 AND status = 'draft'`, [assignmentId]
        );
        const recipients = await client.query(
          `INSERT INTO learning_assignment_recipients (assignment_id, learner_id)
           SELECT $1, learner.id FROM learners learner
           WHERE learner.class_id = $2 AND learner.status = 'active' AND learner.user_id IS NOT NULL
           ON CONFLICT (assignment_id, learner_id) DO NOTHING
           RETURNING learner_id`, [assignmentId, classId]
        );
        const learnerUsers = recipients.rows.length
          ? await client.query(
            `SELECT user_id FROM learners WHERE id = ANY($1::uuid[])`,
            [recipients.rows.map(row => row.learner_id)]
          )
          : { rows: [] };
        if (learnerUsers.rows.length) {
          await client.query(
            `INSERT INTO user_notifications (user_id, section, message, is_read, created_at)
             SELECT recipient, 'learning', $2, FALSE, NOW()
             FROM unnest($1::uuid[]) AS recipient`,
            [learnerUsers.rows.map(row => row.user_id), `New ${type.replace('_', ' ')}: ${title}`]
          );
        }
        if (recipients.rows.length) {
          await client.query(
            `INSERT INTO user_notifications (user_id, section, message, is_read, created_at)
             SELECT DISTINCT guardian.user_id, 'learning', $2, FALSE, NOW()
             FROM learners learner JOIN learner_guardians link ON link.learner_id = learner.id
             JOIN guardians guardian ON guardian.id = link.guardian_id
             WHERE learner.id = ANY($1::uuid[])`,
            [recipients.rows.map(row => row.learner_id), `New ${type.replace('_', ' ')} for your child: ${title}`]
          );
        }
      }
      return assignmentId;
    });

    try { await logAudit(req.session.user.id, publish ? 'PUBLISH_LEARNING_ASSIGNMENT' : 'CREATE_LEARNING_ASSIGNMENT',
      'learning_assignments', result, null, { class_id: classId, subject_id: subjectId, title, status: publish ? 'published' : 'draft' }); }
    catch (error) { console.warn('Assignment saved but audit logging failed:', error.message); }
    req.session.learningResourceUploads = issuedUploads.filter(item => !resourcePaths.includes(item.storage_path));
    setOutcome('success');
    return res.redirect(`/learning/assignments/${result}?success=${publish ? 'published' : 'draft'}`);
  } catch (error) {
    await removeLearningFiles(uploadedFiles);
    const removedPaths = new Set(uploadedFiles.map(file => file.storage_path));
    req.session.learningResourceUploads = (req.session.learningResourceUploads || []).filter(item => !removedPaths.has(item.storage_path));
    setOutcome('error');
    throw error;
  }
}));

router.post('/assignments/:id/publish', requireRole(...ASSIGNMENT_AUTHOR_ROLES),
  measured('learning.assignments.published', async (req, res, setOutcome) => {
  try {
    const assignment = await queryOne(
      `SELECT id, class_id, status, title, assignment_type FROM learning_assignments
       WHERE id = $1 AND ($2::boolean OR teacher_id = $3)`,
      [req.params.id, req.session.user.role === 'director', req.session.user.id]
    );
    if (!assignment || assignment.status !== 'draft') return res.status(404).render('error.njk', {
      title: 'Draft not found', code: 404, message: 'This assignment draft is unavailable.'
    });
    const published = await transaction(async client => {
      await client.query(
        `UPDATE learning_assignments SET status = 'published', published_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status = 'draft'`, [assignment.id]
      );
      const recipients = await client.query(
        `INSERT INTO learning_assignment_recipients (assignment_id, learner_id)
         SELECT $1, learner.id FROM learners learner
         WHERE learner.class_id = $2 AND learner.status = 'active' AND learner.user_id IS NOT NULL
         ON CONFLICT (assignment_id, learner_id) DO NOTHING
         RETURNING learner_id`, [assignment.id, assignment.class_id]
      );
      if (recipients.rowCount) {
        const users = await client.query('SELECT user_id FROM learners WHERE id = ANY($1::uuid[])',
          [recipients.rows.map(row => row.learner_id)]);
        if (users.rowCount) await client.query(
          `INSERT INTO user_notifications (user_id, section, message, is_read, created_at)
           SELECT recipient, 'learning', $2, FALSE, NOW() FROM unnest($1::uuid[]) AS recipient`,
          [users.rows.map(row => row.user_id), `New ${assignment.assignment_type}: ${assignment.title}`]
        );
      }
      return recipients.rowCount;
    });
    await logAudit(req.session.user.id, 'PUBLISH_LEARNING_ASSIGNMENT', 'learning_assignments', assignment.id,
      { status: 'draft' }, { status: 'published', recipient_count: published });
    setOutcome('success');
    return res.redirect(`/learning/assignments/${assignment.id}?success=published`);
  } catch (error) {
    setOutcome('error');
    throw error;
  }
}));

router.get('/assignments/:id', async (req, res, next) => {
  try {
    const assignment = await getAssignment(req.params.id);
    if (!assignment) return res.status(404).render('error.njk', {
      title: 'Assignment not found', code: 404, message: 'This assignment is unavailable.'
    });
    const role = req.session.user.role;
    const isTeacher = TEACHING_ROLES.includes(role) && assignment.teacher_id === req.session.user.id;
    const isStaffReviewer = STAFF_REVIEW_ROLES.includes(role);
    const assignmentFiles = await queryAll(
      `SELECT id, file_name, content_type, size_bytes FROM learning_files
       WHERE assignment_id = $1 AND file_role = 'assignment_resource'
         AND (expires_at IS NULL OR expires_at > NOW()) ORDER BY created_at`, [assignment.id]
    );
    for (const file of assignmentFiles) file.is_image = file.content_type.startsWith('image/');

    if (role === 'parent') {
      const selectedChildId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(req.query.learner || ''))
        ? String(req.query.learner) : null;
      const child = await queryOne(
        `SELECT learner.id, learner.full_name, class.name AS class_name, class.grade,
                recipient.status AS recipient_status, submission.status AS submission_status,
                latest.score, latest.max_marks, latest.percentage, latest.feedback, latest.released_at
         FROM guardians guardian JOIN learner_guardians link ON link.guardian_id = guardian.id
         JOIN learners learner ON learner.id = link.learner_id AND learner.status = 'active'
         JOIN learning_assignment_recipients recipient ON recipient.learner_id = learner.id AND recipient.assignment_id = $1
         JOIN learning_assignments assigned ON assigned.id = recipient.assignment_id AND assigned.status = 'published'
         LEFT JOIN classes class ON class.id = assigned.class_id
         LEFT JOIN learning_submissions submission ON submission.assignment_id = assigned.id AND submission.learner_id = learner.id
         LEFT JOIN LATERAL (SELECT score, max_marks, percentage, feedback, released_at FROM learning_assignment_results
           WHERE submission_id = submission.id ORDER BY version DESC LIMIT 1) latest ON TRUE
         WHERE guardian.user_id = $2 AND ($3::uuid IS NULL OR learner.id = $3)
         ORDER BY learner.full_name LIMIT 1`, [assignment.id, req.session.user.id, selectedChildId]
      );
      if (!child) return res.status(404).render('error.njk', {
        title: 'Assignment unavailable', code: 404,
        message: 'This assignment is not linked to a learner in your family.'
      });
      return res.render('learning/assignment-detail.njk', {
        title: assignment.title, assignment, assignmentFiles, isParent: true, parentLearner: child,
        isTeacher: false, isStaffReviewer: false
      });
    }

    if (isTeacher || isStaffReviewer) {
      const questions = await queryAll(
        `SELECT id, position, prompt, question_type, options, marks
         FROM learning_assignment_questions WHERE assignment_id = $1 ORDER BY position`, [assignment.id]
      );
      const submissions = await queryAll(
        `SELECT recipient.learner_id, learner.full_name AS learner_name, learner.admission_no,
                recipient.status AS recipient_status, submission.id AS submission_id,
                submission.answer_text, submission.answers, submission.status AS submission_status,
                submission.submitted_at, submission.auto_score, submission.auto_feedback,
                latest.score, latest.percentage, latest.feedback, latest.marking_method,
                latest.released_at
         FROM learning_assignment_recipients recipient
         JOIN learners learner ON learner.id = recipient.learner_id
         LEFT JOIN learning_submissions submission
           ON submission.assignment_id = recipient.assignment_id AND submission.learner_id = recipient.learner_id
         LEFT JOIN LATERAL (
           SELECT score, percentage, feedback, marking_method, released_at
           FROM learning_assignment_results result WHERE result.submission_id = submission.id
           ORDER BY version DESC LIMIT 1
         ) latest ON TRUE
         WHERE recipient.assignment_id = $1
         ORDER BY learner.full_name`, [assignment.id]
      );
      const rubric = await queryAll(
        `SELECT id, position, title, description, max_marks
         FROM learning_assignment_rubric_criteria WHERE assignment_id = $1 ORDER BY position`, [assignment.id]
      );
      const rubricScores = submissions.some(row => row.submission_id)
        ? await queryAll(
          `SELECT submission_id, criterion_id, score, feedback
           FROM learning_assignment_rubric_scores
           WHERE assignment_id = $1 AND submission_id = ANY($2::uuid[])`,
          [assignment.id, submissions.map(row => row.submission_id).filter(Boolean)]
        )
        : [];
      for (const row of submissions) {
        row.rubricScores = Object.fromEntries(rubricScores
          .filter(score => score.submission_id === row.submission_id)
          .map(score => [score.criterion_id, score]));
      }
      const submissionFiles = await queryAll(
        `SELECT id, submission_id, file_name, size_bytes, submission_version
         FROM learning_files WHERE assignment_id = $1 AND file_role = 'learner_submission'
         ORDER BY created_at`, [assignment.id]
      );
      for (const row of submissions) row.files = submissionFiles.filter(file => file.submission_id === row.submission_id);
      const keys = isTeacher && questions.length
        ? await authQuery(
          `SELECT question_id, accepted_answers, explanation
           FROM learning_assignment_answer_keys
           WHERE question_id = ANY($1::uuid[])`, [questions.map(question => question.id)]
        )
        : { rows: [] };
      const keyMap = new Map(keys.rows.map(row => [row.question_id, row]));
      for (const question of questions) question.answer_key = keyMap.get(question.id) || null;
      return res.render('learning/assignment-detail.njk', {
        title: assignment.title, assignment, assignmentFiles, questions, submissions, rubric,
        isTeacher, isStaffReviewer, flash_success: assignmentFlash(req.query.success), flash_error: assignmentFlash(req.query.error) || req.query.error
      });
    }

    if (role !== 'learner') return res.status(403).render('error.njk', {
      title: 'Access denied', code: 403, message: 'This assignment is limited to its class and teaching staff.'
    });

    const learner = await queryOne(
      `SELECT id, full_name, class_id FROM learners WHERE user_id = $1 AND status = 'active'`, [req.session.user.id]
    );
    if (!learner) return res.status(404).render('error.njk', {
      title: 'Learner profile unavailable', code: 404, message: 'Ask the school office to link this account to a learner profile.'
    });
    const recipient = await queryOne(
      `SELECT id, status FROM learning_assignment_recipients WHERE assignment_id = $1 AND learner_id = $2`,
      [assignment.id, learner.id]
    );
    if (!recipient || assignment.status !== 'published') return res.status(404).render('error.njk', {
      title: 'Assignment unavailable', code: 404, message: 'This assignment is not available to this learner account.'
    });
    await query(
      `UPDATE learning_assignment_recipients
       SET status = CASE WHEN status = 'assigned' THEN 'opened' ELSE 'in_progress' END,
           opened_at = COALESCE(opened_at, NOW()), updated_at = NOW()
       WHERE assignment_id = $1 AND learner_id = $2`, [assignment.id, learner.id]
    );
    const questions = await queryAll(
      `SELECT id, position, prompt, question_type, options, marks
       FROM learning_assignment_questions WHERE assignment_id = $1 ORDER BY position`, [assignment.id]
    );
    const submission = await queryOne(
      `SELECT id, answer_text, answers, version, status, submitted_at, auto_feedback
       FROM learning_submissions WHERE assignment_id = $1 AND learner_id = $2`, [assignment.id, learner.id]
    );
    const submissionFiles = submission
      ? await queryAll(
        `SELECT id, file_name, size_bytes, submission_version FROM learning_files
         WHERE submission_id = $1 ORDER BY created_at`, [submission.id]
      )
      : [];
    const result = submission
      ? await queryOne(
        `SELECT score, max_marks, percentage, feedback, marking_method, released_at
         FROM learning_assignment_results WHERE submission_id = $1 ORDER BY version DESC LIMIT 1`, [submission.id]
      )
      : null;
    const rubric = result && submission
      ? await queryAll(
        `SELECT criterion.id, criterion.position, criterion.title, criterion.description,
                criterion.max_marks, score.score, score.feedback
         FROM learning_assignment_rubric_criteria criterion
         LEFT JOIN learning_assignment_rubric_scores score
           ON score.criterion_id = criterion.id AND score.submission_id = $2
         WHERE criterion.assignment_id = $1 ORDER BY criterion.position`, [assignment.id, submission.id]
      )
      : [];
    return res.render('learning/assignment-detail.njk', {
      title: assignment.title, assignmentFiles, learner, questions, submission, submissionFiles, result, rubric,
      assignment,
      isTeacher: false, flash_success: req.query.success, flash_error: req.query.error
    });
  } catch (error) { next(error); }
});

router.post('/assignments/:id/save', requireRole('learner'), async (req, res, next) => {
  try {
    const learner = await queryOne(
      `SELECT id FROM learners WHERE user_id = $1 AND status = 'active'`, [req.session.user.id]
    );
    const assignment = await getAssignment(req.params.id);
    const recipient = learner && assignment
      ? await queryOne('SELECT id FROM learning_assignment_recipients WHERE assignment_id = $1 AND learner_id = $2', [assignment.id, learner.id])
      : null;
    if (!learner || !assignment || !recipient || assignment.status !== 'published') return res.sendStatus(404);
    if (assignment.due_at && new Date() > new Date(assignment.due_at)) return res.redirect(`/learning/assignments/${assignment.id}?error=deadline-passed`);
    let answers;
    try { answers = req.body.answers_json ? JSON.parse(req.body.answers_json) : {}; }
    catch { return res.redirect(`/learning/assignments/${assignment.id}?error=invalid-answers`); }
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return res.redirect(`/learning/assignments/${assignment.id}?error=invalid-answers`);
    const questionIds = await queryAll('SELECT id FROM learning_assignment_questions WHERE assignment_id = $1', [assignment.id]);
    const allowedIds = new Set(questionIds.map(question => question.id));
    if (Object.keys(answers).some(id => !allowedIds.has(id))) return res.redirect(`/learning/assignments/${assignment.id}?error=invalid-answers`);
    const existing = await queryOne('SELECT id, version, status FROM learning_submissions WHERE assignment_id = $1 AND learner_id = $2', [assignment.id, learner.id]);
    if (existing && !['draft', 'submitted', 'late', 'returned', 'awaiting_marking', 'auto_marked', 'teacher_marked'].includes(existing.status)) {
      return res.redirect(`/learning/assignments/${assignment.id}?error=already-finalized`);
    }
    const answerText = text(req.body.answer_text, 30000);
    await transaction(async client => {
      const version = Number(existing?.version || 0) + 1;
      const saved = existing
        ? await client.query(
          `UPDATE learning_submissions SET answer_text = $2, answers = $3::jsonb, version = $4,
             status = 'draft', auto_score = NULL, auto_feedback = '', submitted_at = NULL, updated_at = NOW()
           WHERE id = $1 RETURNING id`, [existing.id, answerText, JSON.stringify(answers), version]
        )
        : await client.query(
          `INSERT INTO learning_submissions (assignment_id, learner_id, answer_text, answers, version, status, submitted_at)
           VALUES ($1,$2,$3,$4::jsonb,1,'draft',NULL) RETURNING id`,
          [assignment.id, learner.id, answerText, JSON.stringify(answers)]
        );
      const submissionId = saved.rows[0].id;
      await client.query(
        `INSERT INTO learning_submission_versions (submission_id, version, answer_text, answers)
         VALUES ($1,$2,$3,$4::jsonb)`, [submissionId, version, answerText, JSON.stringify(answers)]
      );
      await client.query(
        `UPDATE learning_assignment_recipients SET status = 'in_progress', updated_at = NOW()
         WHERE assignment_id = $1 AND learner_id = $2`, [assignment.id, learner.id]
      );
    });
    return res.redirect(`/learning/assignments/${assignment.id}?success=draft-saved`);
  } catch (error) { next(error); }
});

router.post('/assignments/:id/submit', requireRole('learner'), uploadLearningFiles.array('submission_files', 5), async (req, res, next) => {
  const uploadedFiles = [];
  try {
    const learner = await queryOne(
      `SELECT id, full_name FROM learners WHERE user_id = $1 AND status = 'active'`, [req.session.user.id]
    );
    const assignment = await getAssignment(req.params.id);
    const recipient = learner && assignment
      ? await queryOne(
        `SELECT id FROM learning_assignment_recipients WHERE assignment_id = $1 AND learner_id = $2`,
        [assignment.id, learner.id]
      )
      : null;
    if (!learner || !assignment || !recipient || assignment.status !== 'published') {
      return res.status(404).render('error.njk', {
        title: 'Assignment unavailable', code: 404,
        message: 'This assignment is not available to this learner account.'
      });
    }
    const existing = await queryOne(
      `SELECT id, version, status FROM learning_submissions WHERE assignment_id = $1 AND learner_id = $2`,
      [assignment.id, learner.id]
    );
    const beforeDeadline = !assignment.due_at || new Date() <= new Date(assignment.due_at);
    if (existing && existing.status !== 'returned' && !beforeDeadline) {
      return res.redirect(`/learning/assignments/${assignment.id}?error=already-finalized`);
    }
    const answerText = text(req.body.answer_text, 30000);
    let answers = {};
    try { answers = req.body.answers_json ? JSON.parse(req.body.answers_json) : {}; }
    catch { return res.redirect(`/learning/assignments/${assignment.id}?error=invalid-answers`); }
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
      return res.redirect(`/learning/assignments/${assignment.id}?error=invalid-answers`);
    }

    const questions = await queryAll(
      `SELECT id, question_type, marks FROM learning_assignment_questions
       WHERE assignment_id = $1 ORDER BY position`, [assignment.id]
    );
    const validQuestionIds = new Set(questions.map(question => question.id));
    if (Object.keys(answers).some(id => !validQuestionIds.has(id))) {
      return res.redirect(`/learning/assignments/${assignment.id}?error=invalid-answers`);
    }
    const keys = assignment.auto_mark && questions.length
      ? await authQuery(
        `SELECT question_id, accepted_answers FROM learning_assignment_answer_keys
         WHERE question_id = ANY($1::uuid[])`, [questions.map(question => question.id)]
      )
      : { rows: [] };
    const keyMap = new Map(keys.rows.map(key => [key.question_id, key.accepted_answers]));
    const gradedQuestions = questions.map(question => ({
      ...question, accepted_answers: keyMap.get(question.id) || null
    }));
    const autoGrade = assignment.auto_mark
      ? gradeObjectiveQuestions(gradedQuestions, answers)
      : { gradable: false, score: null };
    const now = new Date();
    const isLate = assignment.due_at && now > new Date(assignment.due_at);
    const nextVersion = Number(existing?.version || 0) + 1;
    const submissionStatus = autoGrade.gradable && autoGrade.complete
      ? (assignment.results_release === 'immediate' ? 'auto_marked' : 'awaiting_marking')
      : (isLate ? 'late' : 'awaiting_marking');

    const submissionId = await transaction(async client => {
      const saved = existing
        ? await client.query(
          `UPDATE learning_submissions
           SET answer_text = $3, answers = $4::jsonb, version = $5, status = $6,
               auto_score = $7, auto_feedback = $8, submitted_at = NOW(), updated_at = NOW()
           WHERE id = $1 AND learner_id = $2 RETURNING id`,
          [existing.id, learner.id, answerText, JSON.stringify(answers), nextVersion, submissionStatus,
            autoGrade.gradable && autoGrade.complete ? autoGrade.score : null,
            autoGrade.gradable && autoGrade.complete ? 'Automatically checked. Ask your teacher about any question you would like to review.' : '']
        )
        : await client.query(
          `INSERT INTO learning_submissions
            (assignment_id, learner_id, answer_text, answers, version, status, auto_score, auto_feedback)
           VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8) RETURNING id`,
          [assignment.id, learner.id, answerText, JSON.stringify(answers), nextVersion, submissionStatus,
            autoGrade.gradable && autoGrade.complete ? autoGrade.score : null,
            autoGrade.gradable && autoGrade.complete ? 'Automatically checked. Ask your teacher about any question you would like to review.' : '']
        );
      const id = saved.rows[0].id;
      await client.query(
        `INSERT INTO learning_submission_versions (submission_id, version, answer_text, answers)
         VALUES ($1,$2,$3,$4::jsonb)`, [id, nextVersion, answerText, JSON.stringify(answers)]
      );

      const submissionFiles = await storeLearningFiles(req.files, {
        assignmentId: assignment.id, submissionId: id, learnerId: learner.id,
        userId: req.session.user.id, version: nextVersion, role: 'learner_submission'
      });
      uploadedFiles.push(...submissionFiles);
      for (const file of submissionFiles) {
        await client.query(
          `INSERT INTO learning_files
            (assignment_id, submission_id, learner_id, uploaded_by, submission_version, file_role,
             storage_path, file_name, content_type, size_bytes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [file.assignment_id, file.submission_id, file.learner_id, file.uploaded_by,
            file.submission_version, file.file_role, file.storage_path, file.file_name,
            file.content_type, file.size_bytes]
        );
      }

      if (autoGrade.gradable && autoGrade.complete && assignment.results_release === 'immediate') {
        const resultVersion = await client.query(
          `SELECT COALESCE(MAX(version), 0)::int + 1 AS next_version
           FROM learning_assignment_results WHERE submission_id = $1`, [id]
        );
        await client.query(
          `INSERT INTO learning_assignment_results
            (submission_id, learner_id, assignment_id, class_id, subject_id, curriculum_item_id,
             version, academic_year, term, score, max_marks, percentage, feedback, marking_method, marked_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'automatic',NULL)`,
          [id, learner.id, assignment.id, assignment.class_id, assignment.subject_id,
            assignment.curriculum_item_id, resultVersion.rows[0].next_version,
            assignment.academic_year, assignment.term, autoGrade.score, autoGrade.maxMarks,
            Math.round((autoGrade.score / autoGrade.maxMarks) * 10000) / 100,
            'Automatically checked. Ask your teacher about any question you would like to review.']
        );
      }
      await client.query(
        `UPDATE learning_assignment_recipients
         SET status = $3, updated_at = NOW()
         WHERE assignment_id = $1 AND learner_id = $2`,
        [assignment.id, learner.id, submissionStatus]
      );
      const teacher = await client.query('SELECT teacher_id FROM learning_assignments WHERE id = $1', [assignment.id]);
      if (teacher.rows[0]) await client.query(
        `INSERT INTO user_notifications (user_id, section, message, is_read, created_at)
         VALUES ($1, 'learning', $2, FALSE, NOW())`,
        [teacher.rows[0].teacher_id, `${learner.full_name} submitted ${assignment.title}`]
      );
      return id;
    });

    return res.redirect(`/learning/assignments/${assignment.id}?success=submitted`);
  } catch (error) {
    await removeLearningFiles(uploadedFiles);
    next(error);
  }
});

router.get('/files/:id', async (req, res, next) => {
  try {
    const file = await queryOne(
      `SELECT storage_path, file_name, content_type
       FROM learning_files WHERE id = $1 AND (expires_at IS NULL OR expires_at > NOW())`, [req.params.id]
    );
    if (!file) return res.sendStatus(404);
    const object = await fileStorage.downloadPath(file.storage_path);
    if (!object) return res.sendStatus(404);
    const displayInline = file.content_type.startsWith('image/');
    res.set({
      'Content-Type': file.content_type,
      'Content-Disposition': `${displayInline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(safeFileName(file.file_name))}`,
      'Content-Length': String(object.buffer.length),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.send(object.buffer);
  } catch (error) { next(error); }
});

router.post('/assignments/:id/submissions/:submissionId/return', requireRole(...TEACHING_ROLES),
  measured('learning.submissions.returned', async (req, res, setOutcome) => {
  try {
    const assignment = await getAssignment(req.params.id);
    const canManage = assignment
      && (assignment.teacher_id === req.session.user.id || req.session.user.role === 'director');
    const submission = canManage
      ? await queryOne(
        `SELECT submission.id, submission.learner_id, learner.user_id
         FROM learning_submissions submission JOIN learners learner ON learner.id = submission.learner_id
         WHERE submission.id = $1 AND submission.assignment_id = $2`, [req.params.submissionId, assignment.id]
      )
      : null;
    if (!submission) return res.sendStatus(404);
    const feedback = text(req.body.feedback, 12000);
    if (!feedback) return res.redirect(`/learning/assignments/${assignment.id}?error=feedback-required`);
    await transaction(async client => {
      await client.query("UPDATE learning_submissions SET status = 'returned', auto_feedback = $2, updated_at = NOW() WHERE id = $1", [submission.id, feedback]);
      await client.query("UPDATE learning_assignment_recipients SET status = 'returned', updated_at = NOW() WHERE assignment_id = $1 AND learner_id = $2", [assignment.id, submission.learner_id]);
      await createNotification(submission.user_id, 'learning', `Your work for ${assignment.title} was returned for improvement.`);
    });
    await logAudit(req.session.user.id, 'RETURN_LEARNING_SUBMISSION', 'learning_submissions', submission.id, null, { feedback_length: feedback.length });
    setOutcome('success');
    return res.redirect(`/learning/assignments/${assignment.id}?success=returned`);
  } catch (error) {
    setOutcome('error');
    throw error;
  }
}));

router.post('/assignments/:id/submissions/:submissionId/mark', requireRole(...TEACHING_ROLES),
  measured('learning.submissions.marked', async (req, res, setOutcome) => {
  try {
    const assignment = await getAssignment(req.params.id);
    const canManage = assignment
      && (assignment.teacher_id === req.session.user.id || req.session.user.role === 'director');
    const submission = canManage
      ? await queryOne(
        `SELECT submission.id, submission.learner_id, submission.version, submission.auto_score,
                learner.user_id AS learner_user_id
         FROM learning_submissions submission
         JOIN learners learner ON learner.id = submission.learner_id
         WHERE submission.id = $1 AND submission.assignment_id = $2`, [req.params.submissionId, assignment.id]
      )
      : null;
    if (!submission) return res.status(404).render('error.njk', {
      title: 'Submission not found', code: 404, message: 'This submission is unavailable.'
    });

    const rubric = await queryAll(
      `SELECT id, title, max_marks FROM learning_assignment_rubric_criteria
       WHERE assignment_id = $1 ORDER BY position`, [assignment.id]
    );
    const criterionScores = [];
    let score;
    if (rubric.length) {
      for (const criterion of rubric) {
        const rawScore = req.body[`rubric_score_${criterion.id}`];
        const criterionScore = Number(rawScore);
        if (String(rawScore ?? '').trim() === '' || !Number.isFinite(criterionScore)
          || criterionScore < 0 || criterionScore > Number(criterion.max_marks)) {
          return res.redirect(`/learning/assignments/${assignment.id}?error=invalid-rubric-score`);
        }
        criterionScores.push({
          criterion_id: criterion.id,
          score: criterionScore,
          feedback: text(req.body[`rubric_feedback_${criterion.id}`], 4000)
        });
      }
      score = criterionScores.reduce((sum, item) => sum + item.score, 0);
    } else {
      score = Number(req.body.score);
    }
    const feedback = text(req.body.feedback, 12000);
    if (!Number.isFinite(score) || score < 0 || score > Number(assignment.max_marks)) {
      return res.redirect(`/learning/assignments/${assignment.id}?error=invalid-score`);
    }
    const percentage = Math.round((score / Number(assignment.max_marks)) * 10000) / 100;
    await transaction(async client => {
      for (const item of criterionScores) {
        await client.query(
          `INSERT INTO learning_assignment_rubric_scores
            (assignment_id, submission_id, criterion_id, score, feedback, marked_by)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (submission_id, criterion_id) DO UPDATE SET
             score = EXCLUDED.score, feedback = EXCLUDED.feedback, marked_by = EXCLUDED.marked_by,
             updated_at = NOW()`,
          [assignment.id, submission.id, item.criterion_id, item.score, item.feedback, req.session.user.id]
        );
      }
      const version = await client.query(
        `SELECT COALESCE(MAX(version), 0)::int + 1 AS next_version
         FROM learning_assignment_results WHERE submission_id = $1`, [submission.id]
      );
      await client.query(
        `INSERT INTO learning_assignment_results
          (submission_id, learner_id, assignment_id, class_id, subject_id, curriculum_item_id,
           version, academic_year, term, score, max_marks, percentage, feedback, marking_method, marked_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'teacher',$14)`,
        [submission.id, submission.learner_id, assignment.id, assignment.class_id,
          assignment.subject_id, assignment.curriculum_item_id, version.rows[0].next_version,
          assignment.academic_year, assignment.term, score, assignment.max_marks,
          percentage, feedback, req.session.user.id]
      );
      await client.query(
        `UPDATE learning_submissions SET status = 'teacher_marked', updated_at = NOW() WHERE id = $1`,
        [submission.id]
      );
      await client.query(
        `UPDATE learning_assignment_recipients SET status = 'teacher_marked', updated_at = NOW()
         WHERE assignment_id = $1 AND learner_id = $2`, [assignment.id, submission.learner_id]
      );
      await createNotification(submission.learner_user_id, 'learning', `Your work for ${assignment.title} has been marked.`);
    });
    await logAudit(req.session.user.id, 'MARK_LEARNING_ASSIGNMENT', 'learning_submissions', submission.id,
      { status: 'awaiting_marking' }, { score, max_marks: assignment.max_marks, percentage });
    setOutcome('success');
    return res.redirect(`/learning/assignments/${assignment.id}?success=marked`);
  } catch (error) {
    setOutcome('error');
    throw error;
  }
}));

router.get('/progress', requireRole('learner'), async (req, res, next) => {
  try {
    const learner = await queryOne(
      `SELECT id, full_name, admission_no, class_id FROM learners
       WHERE user_id = $1 AND status = 'active'`, [req.session.user.id]
    );
    if (!learner) return res.status(404).render('error.njk', {
      title: 'Academic profile unavailable', code: 404,
      message: 'Ask the school office to link this account to a learner profile.'
    });
    const [results, outcomes, coursePractice] = await Promise.all([
      queryAll(
        `SELECT DISTINCT ON (result.submission_id)
                result.id, result.assignment_id, assignment.title, assignment.assignment_type,
                subject.name AS subject_name, result.academic_year, result.term,
                result.score, result.max_marks, result.percentage, result.feedback,
                result.marking_method, result.released_at, item.item_text AS outcome_text
         FROM learning_assignment_results result
         JOIN learning_assignments assignment ON assignment.id = result.assignment_id
         JOIN subjects subject ON subject.id = result.subject_id
         LEFT JOIN curriculum_items item ON item.id = result.curriculum_item_id
         WHERE result.learner_id = $1
         ORDER BY result.submission_id, result.version DESC`, [learner.id]
      ),
      queryAll(
        `WITH evidence AS (
           SELECT curriculum_item_id, percentage FROM learning_assignment_results WHERE learner_id = $1 AND curriculum_item_id IS NOT NULL
           UNION ALL
           SELECT course.curriculum_item_id, attempt.percentage FROM learning_exercise_attempts attempt
           JOIN learning_course_lessons lesson ON lesson.id = attempt.lesson_id
           JOIN learning_courses course ON course.id = lesson.course_id
           WHERE attempt.learner_id = $1 AND course.curriculum_item_id IS NOT NULL
         )
         SELECT item.id, item.item_text, item.subject,
                ROUND(AVG(evidence.percentage), 1) AS average_percentage,
                COUNT(*)::int AS assessment_count
         FROM evidence JOIN curriculum_items item ON item.id = evidence.curriculum_item_id
         GROUP BY item.id, item.item_text, item.subject
         ORDER BY item.subject, item.item_text`, [learner.id]
      ),
      queryAll(
        `SELECT course.id AS course_id, course.title, subject.name AS subject_name,
                COUNT(attempt.id)::int AS attempt_count,
                ROUND(AVG(attempt.percentage), 1) AS average_percentage,
                MAX(attempt.created_at) AS last_attempt_at
         FROM learning_exercise_attempts attempt
         JOIN learning_course_lessons lesson ON lesson.id = attempt.lesson_id
         JOIN learning_courses course ON course.id = lesson.course_id
         LEFT JOIN subjects subject ON subject.id = course.subject_id
         WHERE attempt.learner_id = $1
         GROUP BY course.id, course.title, subject.name
         ORDER BY MAX(attempt.created_at) DESC`, [learner.id]
      )
    ]);
    return res.render('learning/progress.njk', { title: 'My learning progress', learner, results, outcomes, coursePractice });
  } catch (error) { next(error); }
});

module.exports = router;
