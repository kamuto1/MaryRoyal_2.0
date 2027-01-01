'use strict';

const crypto = require('crypto');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const PDFDocument = require('pdfkit');
const router = express.Router();
const { metric } = require('@vercel/functions');
const { query, queryAll, queryOne, authQuery, transaction } = require('../db/connection');
const { requireAuth, requireRole, logAudit } = require('../middleware/auth');
const { createNotification, notifyRoles } = require('../lib/notifications');
const { gradeObjectiveQuestions, normalizeAnswer, parseYoutubeVideoId } = require('../lib/learning');
const { draftFromApprovedCurriculum } = require('../lib/local-learning-ai');
const { getSchoolIdentity, getSchoolCrestFilePath } = require('../lib/school-identity');

const SCHOOL = getSchoolIdentity();
const SCHOOL_LOGO_PATH = getSchoolCrestFilePath(SCHOOL);

const AUTHOR_ROLES = ['teacher', 'senior_teacher', 'head_teacher', 'deputy', 'director', 'developer'];
const REVIEW_ROLES = ['head_teacher', 'deputy', 'director', 'developer', 'senior_teacher'];
const COURSE_CATEGORIES = [
  'Mathematics', 'English', 'Kiswahili', 'Science and Technology', 'Computer Studies',
  'Digital Literacy', 'Coding and Programming', 'Robotics and STEM', 'Environmental Education',
  'Agriculture', 'Creative Arts', 'Life Skills', 'Financial Literacy', 'Entrepreneurship', 'Research and Innovation'
];

function clean(value, max = 4000) { return String(value ?? '').trim().slice(0, max); }

const CURRICULUM_SUBJECT_ALIASES = {
  mathematics: ['mathematics', 'mathematical activities'],
  english: ['english', 'english language activities'],
  kiswahili: ['kiswahili', 'kiswahili language activities'],
  'science and technology': ['science and technology', 'science and technology activities', 'environmental activities', 'integrated science'],
  'computer studies': ['computer studies', 'digital literacy'],
  'digital literacy': ['digital literacy', 'computer studies']
};

async function getCourseAuthoringOptions(user) {
  const allSubjects = await queryAll('SELECT id, name FROM subjects ORDER BY name');
  const teacherScoped = ['teacher', 'senior_teacher'].includes(user.role);
  if (!teacherScoped) return { subjects: allSubjects.map(subject => ({ ...subject, grades: [0,1,2,3,4,5,6,7,8,9] })), gradeOptions: [0,1,2,3,4,5,6,7,8,9], noTeachingAssignments: false };
  const allocations = await queryAll(
    `SELECT DISTINCT class.grade, subject.id AS subject_id
     FROM class_subjects assignment
     JOIN classes class ON class.id = assignment.class_id
     JOIN subjects subject ON subject.id = assignment.subject_id
     WHERE (assignment.teacher_id = $1 OR class.class_teacher_id = $1)
       AND class.grade IS NOT NULL
     ORDER BY class.grade, subject.id`, [user.id]
  );
  const subjectGrades = new Map();
  allocations.forEach(row => {
    const grades = subjectGrades.get(row.subject_id) || [];
    grades.push(Number(row.grade));
    subjectGrades.set(row.subject_id, grades);
  });
  const subjects = allSubjects.filter(subject => subjectGrades.has(subject.id))
    .map(subject => ({ ...subject, grades: subjectGrades.get(subject.id) }));
  return { subjects, gradeOptions: [...new Set(allocations.map(row => Number(row.grade)))].sort((a, b) => a - b), noTeachingAssignments: !subjects.length };
}

function curriculumSubjectNames(subjectName) {
  const key = String(subjectName || '').trim().toLowerCase();
  return CURRICULUM_SUBJECT_ALIASES[key] || [key];
}

function learnerBand(grade) {
  const value = Number(grade);
  if (value === 0) return { key: 'eye', label: 'EYE Section', min: 0, max: 0 };
  if (value >= 1 && value <= 3) return { key: 'lower_primary', label: 'Lower Primary', min: 1, max: 3 };
  if (value >= 4 && value <= 6) return { key: 'upper_primary', label: 'Upper Primary', min: 4, max: 6 };
  if (value >= 7 && value <= 9) return { key: 'junior_secondary', label: 'Junior Secondary', min: 7, max: 9 };
  return null;
}

async function getLearner(userId) {
  return queryOne(
    `SELECT learner.id, learner.full_name, learner.class_id, class.grade
     FROM learners learner LEFT JOIN classes class ON class.id = learner.class_id
     WHERE learner.user_id = $1 AND learner.status = 'active'`, [userId]
  );
}

async function recordActivity(client, learnerId, type, courseId) {
  await client.query(
    `INSERT INTO learning_activity_days (learner_id, activity_date, activity_type, course_id)
     VALUES ($1, (NOW() AT TIME ZONE 'Africa/Nairobi')::date, $2, $3)
     ON CONFLICT (learner_id, activity_date, activity_type, course_id) DO NOTHING`,
    [learnerId, type, courseId]
  );
}

async function getLearningStreak(learnerId) {
  const rows = await queryAll(
    `SELECT DISTINCT activity_date FROM learning_activity_days
     WHERE learner_id = $1 ORDER BY activity_date DESC LIMIT 90`, [learnerId]
  );
  const dates = new Set(rows.map(row => new Date(row.activity_date).toISOString().slice(0, 10)));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(new Date());
  const yesterdayDate = new Date(`${today}T12:00:00+03:00`);
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(yesterdayDate);
  let cursor = dates.has(today) ? today : yesterday;
  if (!dates.has(cursor)) return 0;
  let count = 0;
  while (dates.has(cursor)) {
    count += 1;
    const previous = new Date(`${cursor}T12:00:00+03:00`);
    previous.setDate(previous.getDate() - 1);
    cursor = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(previous);
  }
  return count;
}

async function refreshCourseCompletion(client, enrollment, course) {
  const required = await client.query(
    `SELECT COUNT(*)::int AS total FROM learning_course_lessons WHERE course_id = $1 AND required = TRUE`, [course.id]
  );
  const done = await client.query(
    `SELECT COUNT(*)::int AS total FROM learning_lesson_progress progress
     JOIN learning_course_lessons lesson ON lesson.id = progress.lesson_id
     WHERE progress.enrollment_id = $1 AND lesson.required = TRUE AND progress.completed_at IS NOT NULL`, [enrollment.id]
  );
  if (!required.rows[0].total || done.rows[0].total < required.rows[0].total) return null;

  const assessment = await client.query(
    `WITH best_lesson_attempts AS (
       SELECT lesson.id, MAX(attempt.percentage) AS percentage
       FROM learning_course_lessons lesson
       JOIN learning_exercise_attempts attempt ON attempt.lesson_id = lesson.id AND attempt.learner_id = $2
       WHERE lesson.course_id = $1
       GROUP BY lesson.id
     )
     SELECT COUNT(*)::int AS total, COALESCE(AVG(percentage), 100)::numeric(5,2) AS average
     FROM best_lesson_attempts`, [course.id, enrollment.learner_id]
  );
  if (Number(assessment.rows[0].average) < Number(course.certificate_min_percent)) return null;

  await client.query(
    `UPDATE learning_course_enrollments SET completed_at = COALESCE(completed_at, NOW()), status = 'completed'
     WHERE id = $1`, [enrollment.id]
  );
  const certificate = await client.query(
    `INSERT INTO learning_course_certificates (enrollment_id, learner_id, course_id, certificate_code)
     VALUES ($1,$2,$3,$4) ON CONFLICT (enrollment_id) DO NOTHING
     RETURNING id`,
    [enrollment.id, enrollment.learner_id, course.id, `MRS-${crypto.randomBytes(6).toString('hex').toUpperCase()}`]
  );
  return certificate.rowCount > 0;
}

router.use(requireAuth);

router.get('/courses', async (req, res, next) => {
  try {
    if (req.session.user.role !== 'learner') return res.redirect('/learning/courses/manage');
    const learner = await getLearner(req.session.user.id);
    if (!learner) return res.status(404).render('error.njk', { title: 'Learner profile unavailable', code: 404, message: 'Ask the school office to link this account to a learner profile.' });
    const grade = Number(learner.grade || 3);
    const band = learnerBand(grade);
    if (!band) return res.status(422).render('error.njk', { title: 'Class level unavailable', code: 422, message: 'Your class level is not set to a supported learning phase.' });
    const [courses, weakSubjects, streak] = await Promise.all([
      queryAll(
        `SELECT course.id, course.title, course.description, course.category, course.grade_min, course.grade_max,
                course.difficulty, course.duration_minutes, subject.name AS subject_name,
                enrollment.status AS enrollment_status, enrollment.id AS enrollment_id,
                (SELECT COUNT(*)::int FROM learning_course_lessons lesson WHERE lesson.course_id = course.id) AS lesson_count,
                (SELECT COUNT(*)::int FROM learning_lesson_progress progress
                 JOIN learning_course_lessons lesson ON lesson.id = progress.lesson_id
                 WHERE lesson.course_id = course.id AND progress.enrollment_id = enrollment.id AND progress.completed_at IS NOT NULL) AS completed_lessons
         FROM learning_courses course
         LEFT JOIN subjects subject ON subject.id = course.subject_id
         LEFT JOIN learning_course_enrollments enrollment ON enrollment.course_id = course.id AND enrollment.learner_id = $1
         WHERE course.status = 'published'
           AND course.grade_min >= $2 AND course.grade_max <= $3
         ORDER BY (enrollment.id IS NOT NULL) DESC, course.title`,
        [learner.id, band.min, band.max]
      ),
      queryAll(
        `WITH evidence AS (
           SELECT subject_id, percentage FROM learning_assignment_results WHERE learner_id = $1
           UNION ALL
           SELECT mark.subject_id, (mark.score * 100.0 / NULLIF(exam.max_marks, 0))::numeric AS percentage
           FROM marks mark JOIN exams exam ON exam.id = mark.exam_id
           WHERE mark.learner_id = $1 AND mark.score IS NOT NULL AND exam.max_marks > 0
         UNION ALL
         SELECT course.subject_id, attempt.percentage
         FROM learning_exercise_attempts attempt
         JOIN learning_course_lessons lesson ON lesson.id = attempt.lesson_id
         JOIN learning_courses course ON course.id = lesson.course_id
         WHERE attempt.learner_id = $1 AND course.subject_id IS NOT NULL
         )
         SELECT evidence.subject_id, subject.name AS subject_name,
                ROUND(AVG(evidence.percentage), 1) AS average_percentage, COUNT(*)::int AS assessment_count
         FROM evidence JOIN subjects subject ON subject.id = evidence.subject_id
         GROUP BY evidence.subject_id, subject.name HAVING AVG(evidence.percentage) < 60
         ORDER BY AVG(evidence.percentage)`, [learner.id]
      ),
      getLearningStreak(learner.id)
    ]);
    return res.render('learning/courses.njk', {
      title: 'My Learning · Free Courses', learner, grade, band, courses, weakSubjects, streak,
      categories: COURSE_CATEGORIES
    });
  } catch (error) { next(error); }
});

router.get('/courses/manage', requireRole(...AUTHOR_ROLES), async (req, res, next) => {
  try {
    const reviewer = REVIEW_ROLES.includes(req.session.user.role);
    const [ownCourses, pendingCourses] = await Promise.all([queryAll(
      `SELECT course.id, course.author_id, course.title, course.category, course.status, course.grade_min, course.grade_max,
              course.created_at, subject.name AS subject_name,
              (SELECT COUNT(*)::int FROM learning_course_lessons lesson WHERE lesson.course_id = course.id) AS lesson_count
       FROM learning_courses course LEFT JOIN subjects subject ON subject.id = course.subject_id
       WHERE course.author_id = $1
       ORDER BY (course.status = 'pending_review') DESC, course.updated_at DESC LIMIT 200`, [req.session.user.id]
    ), reviewer ? queryAll(
      `SELECT course.id, course.author_id, course.title, course.category, course.status, course.grade_min, course.grade_max,
              course.created_at, subject.name AS subject_name,
              (SELECT COUNT(*)::int FROM learning_course_lessons lesson WHERE lesson.course_id = course.id) AS lesson_count
       FROM learning_courses course LEFT JOIN subjects subject ON subject.id = course.subject_id
       WHERE course.status = 'pending_review' AND course.author_id <> $1
       ORDER BY course.created_at ASC LIMIT 200`, [req.session.user.id]
    ) : Promise.resolve([])]);
    const flash_success = req.query.success === 'updated' ? 'Course changes were sent for review.'
      : req.query.success === 'submitted' ? 'Course was submitted for review.'
        : req.query.success === 'published' ? 'Course approved and published for learners.' : null;
    return res.render('learning/course-manage.njk', { title: 'Manage free courses', courses: ownCourses, pendingCourses, canCreate: true, flash_success, pendingCount: pendingCourses.length, reviewer });
  } catch (error) { next(error); }
});

router.get('/courses/new', requireRole(...AUTHOR_ROLES), async (req, res, next) => {
  try {
    const authoring = await getCourseAuthoringOptions(req.session.user);
    const defaultGrade = authoring.gradeOptions.length ? authoring.gradeOptions[0] : 3;
    return res.render('learning/course-form.njk', { title: 'Create a free course', ...authoring, categories: COURSE_CATEGORIES, values: { grade_min: defaultGrade, grade_max: defaultGrade }, errors: [] });
  } catch (error) { next(error); }
});

router.get('/courses/curriculum-options', requireRole(...AUTHOR_ROLES), async (req, res, next) => {
  try {
    const grade = Number(req.query.grade);
    const subjectId = clean(req.query.subject_id, 40);
    if (!Number.isInteger(grade) || grade < 1 || grade > 9 || !subjectId) return res.json({ outcomes: [] });
    if (['teacher', 'senior_teacher'].includes(req.session.user.role)) {
      const taught = await queryOne(
        `SELECT EXISTS (SELECT 1 FROM class_subjects assignment JOIN classes class ON class.id = assignment.class_id
          WHERE class.grade = $1 AND assignment.subject_id = $2
            AND (assignment.teacher_id = $3 OR class.class_teacher_id = $3)) AS allowed`,
        [grade, subjectId, req.session.user.id]
      );
      if (!taught?.allowed) return res.status(403).json({ error: 'That grade and learning area are not in your teaching assignments. Choose one of your assigned classes and subjects.' });
    }
    const subject = await queryOne('SELECT name FROM subjects WHERE id = $1', [subjectId]);
    if (!subject) return res.status(404).json({ error: 'The selected learning area is no longer available.' });
    const curriculumNames = curriculumSubjectNames(subject.name);
    const outcomes = await queryAll(
      `SELECT outcome.id, outcome.item_text AS outcome,
              sub.item_text AS sub_strand, strand.item_text AS strand
       FROM curriculum_items outcome
       JOIN curriculum_items sub ON sub.id = outcome.parent_id AND sub.item_type = 'sub_strand'
       JOIN curriculum_items strand ON strand.id = sub.parent_id AND strand.item_type = 'strand'
       WHERE outcome.grade = $1 AND lower(outcome.subject) = ANY($2::text[]) AND outcome.item_type = 'outcome'
         AND outcome.approved_at IS NOT NULL AND outcome.superseded_at IS NULL
         AND sub.approved_at IS NOT NULL AND sub.superseded_at IS NULL
         AND strand.approved_at IS NOT NULL AND strand.superseded_at IS NULL
       ORDER BY strand.item_text, sub.item_text, outcome.item_text`, [grade, curriculumNames]
    );
    res.set('Cache-Control', 'private, max-age=60');
    return res.json({ outcomes });
  } catch (error) { next(error); }
});

router.get('/courses/curriculum-draft', requireRole(...AUTHOR_ROLES), async (req, res, next) => {
  try {
    const grade = Number(req.query.grade);
    const outcomeId = clean(req.query.outcome_id, 40);
    if (!Number.isInteger(grade) || grade < 1 || grade > 9 || !outcomeId) return res.status(400).json({ error: 'Choose a curriculum outcome first.' });
    const outcome = await queryOne(
      `SELECT outcome.id, outcome.grade, outcome.subject, outcome.item_text AS outcome,
              sub.item_text AS sub_strand, strand.item_text AS strand
       FROM curriculum_items outcome
       JOIN curriculum_items sub ON sub.id = outcome.parent_id AND sub.item_type = 'sub_strand'
       JOIN curriculum_items strand ON strand.id = sub.parent_id AND strand.item_type = 'strand'
       WHERE outcome.id = $1 AND outcome.grade = $2 AND outcome.item_type = 'outcome'
         AND outcome.approved_at IS NOT NULL AND outcome.superseded_at IS NULL
         AND sub.approved_at IS NOT NULL AND sub.superseded_at IS NULL
         AND strand.approved_at IS NOT NULL AND strand.superseded_at IS NULL`, [outcomeId, grade]
    );
    if (!outcome) return res.status(404).json({ error: 'That approved curriculum outcome is no longer available.' });
    if (['teacher', 'senior_teacher'].includes(req.session.user.role)) {
      const curriculumNames = curriculumSubjectNames(outcome.subject);
      const taught = await queryOne(
        `SELECT EXISTS (SELECT 1 FROM class_subjects assignment JOIN classes class ON class.id = assignment.class_id
          JOIN subjects subject ON subject.id = assignment.subject_id
          WHERE class.grade = $1 AND (lower(subject.name) = ANY($2::text[]) OR lower(subject.name) = lower($3))
            AND (assignment.teacher_id = $4 OR class.class_teacher_id = $4)) AS allowed`,
        [grade, curriculumNames, outcome.subject, req.session.user.id]
      );
      if (!taught?.allowed) return res.status(403).json({ error: 'That curriculum outcome is outside your teaching assignments.' });
    }
    const assistantLesson = await queryOne(
      `SELECT lesson.learning_experiences, lesson.key_questions, lesson.resources, lesson.assessment
       FROM curriculum_lessons lesson JOIN curriculum_schemes scheme ON scheme.id = lesson.scheme_id
       WHERE scheme.status = 'active' AND scheme.grade = $1 AND lower(scheme.subject) = lower($2)
         AND lower(lesson.sub_strand) = lower($3)
       ORDER BY scheme.year DESC, lesson.term, lesson.week, lesson.lesson_no LIMIT 1`,
      [grade, outcome.subject, outcome.sub_strand]
    );
    const lines = [
      `Curriculum strand: ${outcome.strand}`,
      `Sub-strand: ${outcome.sub_strand}`,
      `Approved learning outcome: ${outcome.outcome}`
    ];
    if (assistantLesson?.learning_experiences) lines.push(`Suggested learning experiences: ${assistantLesson.learning_experiences}`);
    if (assistantLesson?.key_questions) lines.push(`Key question: ${assistantLesson.key_questions}`);
    if (assistantLesson?.resources) lines.push(`Suggested resources: ${assistantLesson.resources}`);
    if (assistantLesson?.assessment) lines.push(`Check understanding: ${assistantLesson.assessment}`);
    const curriculumDraft = await draftFromApprovedCurriculum({
      grade, subject: outcome.subject, strand: outcome.strand, subStrand: outcome.sub_strand,
      outcome: outcome.outcome,
      assistantLesson: assistantLesson ? lines.slice(3).join('\n') : ''
    });
    return res.json({
      ...(curriculumDraft || {
        title: outcome.sub_strand,
        description: `A Grade ${grade} learning course for ${outcome.subject}. Learners will explore ${outcome.outcome}`,
        lesson: { title: outcome.sub_strand, content: lines.join('\n\n') }
      }),
      source: curriculumDraft ? 'local_ai' : 'approved_curriculum_template', outcomeId
    });
  } catch (error) { next(error); }
});

router.get('/courses/youtube-search', requireRole(...AUTHOR_ROLES), async (req, res, next) => {
  const search = clean(req.query.q, 160);
  if (!search) return res.status(400).json({ error: 'Enter a topic to search.' });
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(search)}`;
  const apiKey = process.env.YOUTUBE_DATA_API_KEY;
  if (!apiKey) return res.json({ results: [], searchUrl });
  try {
    const endpoint = new URL('https://youtube.googleapis.com/youtube/v3/search');
    endpoint.search = new URLSearchParams({ key: apiKey, part: 'snippet', type: 'video', safeSearch: 'moderate', videoEmbeddable: 'true', maxResults: '6', q: search }).toString();
    const response = await fetch(endpoint, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    if (!response.ok) return res.json({ results: [], searchUrl });
    const payload = await response.json();
    return res.json({ results: (payload.items || []).map(item => ({
      videoId: item.id?.videoId,
      title: clean(item.snippet?.title, 180),
      channel: clean(item.snippet?.channelTitle, 120),
      url: `https://www.youtube.com/watch?v=${item.id?.videoId}`
    })).filter(item => /^[A-Za-z0-9_-]{11}$/.test(item.videoId || '')), searchUrl });
  } catch (error) { next(error); }
});

router.get('/courses/:id/edit', requireRole(...AUTHOR_ROLES), async (req, res, next) => {
  try {
    const course = await queryOne(
      `SELECT * FROM learning_courses WHERE id = $1 AND author_id = $2 AND status = 'pending_review'`,
      [req.params.id, req.session.user.id]
    );
    if (!course) return res.status(404).render('error.njk', { title: 'Course unavailable', code: 404, message: 'Only your courses awaiting review can be edited.' });
    const enrolled = await queryOne('SELECT EXISTS (SELECT 1 FROM learning_course_enrollments WHERE course_id = $1) AS enrolled', [course.id]);
    if (enrolled.enrolled) return res.status(409).render('error.njk', { title: 'Course already in use', code: 409, message: 'This course has learner progress and cannot be edited in its current review state.' });
    const [authoring, lessons, exercises] = await Promise.all([
      getCourseAuthoringOptions(req.session.user),
      queryAll('SELECT * FROM learning_course_lessons WHERE course_id = $1 ORDER BY position', [course.id]),
      queryAll(
        `SELECT exercise.lesson_id, exercise.prompt, exercise.question_type AS type, exercise.options, exercise.marks,
                answer.accepted_answers AS "acceptedAnswers", answer.explanation
         FROM learning_exercises exercise JOIN learning_course_lessons lesson ON lesson.id = exercise.lesson_id
         JOIN learning_exercise_answer_keys answer ON answer.exercise_id = exercise.id
         WHERE lesson.course_id = $1 ORDER BY lesson.position, exercise.position`, [course.id]
      )
    ]);
    const lessonsJson = lessons.map(lesson => ({
      title: lesson.title, content: lesson.content,
      youtube_url: lesson.youtube_video_id ? `https://www.youtube.com/watch?v=${lesson.youtube_video_id}` : '',
      estimated_minutes: lesson.estimated_minutes, required: lesson.required,
      exercises: exercises.filter(exercise => exercise.lesson_id === lesson.id).map(({ lesson_id, ...exercise }) => ({
        ...exercise,
        options: typeof exercise.options === 'string' ? JSON.parse(exercise.options) : exercise.options,
        acceptedAnswers: typeof exercise.acceptedAnswers === 'string' ? JSON.parse(exercise.acceptedAnswers) : exercise.acceptedAnswers
      }))
    }));
    const values = {
      ...course, subject_id: course.subject_id || '', curriculum_item_id: course.curriculum_item_id || '',
      lessons_json: JSON.stringify(lessonsJson, null, 2), youtube_reviewed: lessons.every(lesson => !lesson.youtube_video_id || lesson.youtube_reviewed_by)
    };
    return res.render('learning/course-form.njk', {
      title: 'Edit course', ...authoring, categories: COURSE_CATEGORIES, values, errors: [],
      editingCourseId: course.id
    });
  } catch (error) { next(error); }
});

async function saveCourse(req, res, next, editingId = null) {
  try {
    let existingCourse = null;
    if (editingId) {
      existingCourse = await queryOne(
        `SELECT id FROM learning_courses WHERE id = $1 AND author_id = $2 AND status = 'pending_review'`,
        [editingId, req.session.user.id]
      );
      const enrolled = existingCourse && await queryOne('SELECT EXISTS (SELECT 1 FROM learning_course_enrollments WHERE course_id = $1) AS enrolled', [editingId]);
      if (!existingCourse || enrolled.enrolled) return res.status(409).render('error.njk', { title: 'Course cannot be edited', code: 409, message: 'This course is unavailable for editing or already has learner progress.' });
    }
    const title = clean(req.body.title, 180);
    const description = clean(req.body.description, 5000);
    const category = COURSE_CATEGORIES.includes(req.body.category) ? req.body.category : '';
    const subjectRaw = clean(req.body.subject_id, 40);
    const curriculumRaw = clean(req.body.curriculum_item_id, 40);
    const subjectId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(subjectRaw) ? subjectRaw : null;
    const curriculumItemId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(curriculumRaw) ? curriculumRaw : null;
    const gradeMin = Number(req.body.grade_min || 3);
    const gradeMax = Number(req.body.grade_max || gradeMin);
    const difficulty = ['beginner', 'intermediate', 'advanced'].includes(req.body.difficulty) ? req.body.difficulty : 'beginner';
    const duration = Number(req.body.duration_minutes || 60);
    const minPercent = Number(req.body.certificate_min_percent || 60);
    const values = { ...req.body, title, description, category, subject_id: subjectId, certificate_enabled: true };
    const errors = [];
    if (title.length < 3 || !description || !category) errors.push('Add a course title, description and category.');
    if (!subjectId) errors.push('Choose a learning area from your teaching assignments.');
    if (curriculumRaw && !curriculumItemId) errors.push('Choose an approved learning outcome from the list.');
    const minBand = learnerBand(gradeMin);
    const maxBand = learnerBand(gradeMax);
    if (![gradeMin, gradeMax].every(value => Number.isInteger(value) && value >= 1 && value <= 9) || gradeMin > gradeMax) errors.push('Choose a valid grade range from Grade 1 to Grade 9.');
    else if (!minBand || !maxBand || minBand.key !== maxBand.key) errors.push('Choose grades from one learner group only: Lower Primary (Grades 1–3), Upper Primary (Grades 4–6), or JSS (Grades 7–9).');
    if (!Number.isInteger(duration) || duration < 5 || duration > 100000) errors.push('Enter an estimated course duration of at least five minutes.');
    if (!Number.isFinite(minPercent) || minPercent < 0 || minPercent > 100) errors.push('Certificate threshold must be between 0 and 100%.');
    if (req.body.course_kind === 'curriculum_support' && !curriculumItemId) errors.push('Choose an approved strand and learning outcome for a curriculum support course.');
    if (curriculumItemId) {
      const outcome = await queryOne(
        `SELECT id FROM curriculum_items
         WHERE id = $1 AND grade BETWEEN $2 AND $3 AND item_type = 'outcome'
           AND approved_at IS NOT NULL AND superseded_at IS NULL
           AND ($4::text[] IS NULL OR lower(subject) = ANY($4::text[]))`,
        [curriculumItemId, gradeMin, gradeMax, curriculumSubjectNames((await queryOne('SELECT name FROM subjects WHERE id = $1', [subjectId]))?.name)]
      );
      if (!outcome) errors.push('Choose an approved curriculum outcome within this course’s grade range and subject.');
    }
    let lessons = [];
    try { lessons = JSON.parse(req.body.lessons_json || '[]'); } catch { errors.push('Review the lessons JSON.'); }
    const youtubeReviewed = req.body.youtube_reviewed === 'on';
    if (!Array.isArray(lessons) || lessons.length < 1 || lessons.length > 100) errors.push('Add between 1 and 100 lessons.');
    if (!errors.length && subjectId && ['teacher', 'senior_teacher'].includes(req.session.user.role)) {
      const allowedGrades = await queryAll(
        `SELECT DISTINCT class.grade FROM class_subjects assignment JOIN classes class ON class.id = assignment.class_id
         WHERE assignment.subject_id = $1 AND class.grade BETWEEN $2 AND $3
           AND (assignment.teacher_id = $4 OR class.class_teacher_id = $4)`, [subjectId, gradeMin, gradeMax, req.session.user.id]
      );
      if (allowedGrades.length !== gradeMax - gradeMin + 1) errors.push('Choose only grades assigned to you for this learning area.');
    }
    const lessonRecords = [];
    if (Array.isArray(lessons)) lessons.forEach((lesson, index) => {
      const lessonTitle = clean(lesson.title, 180);
      const content = clean(lesson.content, 20000);
      const youtubeVideoId = lesson.youtube_url ? parseYoutubeVideoId(lesson.youtube_url) : null;
      const estimated = Number(lesson.estimated_minutes || 15);
      const exercises = Array.isArray(lesson.exercises) ? lesson.exercises : [];
      if (!lessonTitle || (lesson.youtube_url && !youtubeVideoId) || !Number.isInteger(estimated) || estimated < 1 || exercises.length > 100) errors.push(`Lesson ${index + 1} needs a title and valid duration or video link.`);
      if (youtubeVideoId && !youtubeReviewed) errors.push('Preview each lesson video and confirm it is suitable for learners before submitting the course.');
      const parsedExercises = exercises.map((exercise, exerciseIndex) => {
        const prompt = clean(exercise.prompt, 4000);
        const type = ['multiple_choice', 'true_false', 'fill_blank', 'short_answer'].includes(exercise.type) ? exercise.type : '';
        const marks = Number(exercise.marks || 1);
        const options = Array.isArray(exercise.options) ? exercise.options.map(option => clean(option, 250)).filter(Boolean) : [];
        const acceptedAnswers = Array.isArray(exercise.acceptedAnswers) ? exercise.acceptedAnswers.map(answer => clean(answer, 400)).filter(Boolean) : [];
        if (!prompt || !type || !acceptedAnswers.length || !Number.isFinite(marks) || marks <= 0
          || (type === 'multiple_choice' && (options.length < 2 || !acceptedAnswers.every(answer => options.includes(answer))))) {
          errors.push(`Lesson ${index + 1}, exercise ${exerciseIndex + 1} needs a prompt, valid type and accepted answer.`);
        }
        return { prompt, type, marks, options, acceptedAnswers, explanation: clean(exercise.explanation, 4000) };
      });
      lessonRecords.push({ title: lessonTitle, content, youtubeVideoId, youtubeReviewed, estimated, required: lesson.required !== false, exercises: parsedExercises });
    });
    if (errors.length) {
      const authoring = await getCourseAuthoringOptions(req.session.user);
      return res.status(422).render('learning/course-form.njk', { title: editingId ? 'Edit course' : 'Create a free course', ...authoring, categories: COURSE_CATEGORIES, values, errors, editingCourseId: editingId });
    }

    const courseId = await transaction(async client => {
      let id = editingId;
      if (editingId) {
        const lockedCourse = await client.query(
          `SELECT id FROM learning_courses WHERE id=$1 AND author_id=$2 AND status='pending_review' FOR UPDATE`,
          [editingId, req.session.user.id]
        );
        const enrollment = await client.query('SELECT EXISTS (SELECT 1 FROM learning_course_enrollments WHERE course_id=$1) AS enrolled', [editingId]);
        if (!lockedCourse.rowCount || enrollment.rows[0].enrolled) throw new Error('Course can no longer be edited because its review status changed or learners enrolled.');
        const updated = await client.query(
          `UPDATE learning_courses SET title=$2, description=$3, category=$4, subject_id=$5, curriculum_item_id=$6,
             grade_min=$7, grade_max=$8, difficulty=$9, duration_minutes=$10, course_kind=$11,
             certificate_enabled=TRUE, certificate_min_percent=$12, status='pending_review', published_at=NULL, updated_at=NOW()
           WHERE id=$1 AND author_id=$13 AND status='pending_review' RETURNING id`,
          [editingId, title, description, category, subjectId, curriculumItemId, gradeMin, gradeMax,
            difficulty, duration, req.body.course_kind === 'curriculum_support' ? 'curriculum_support' : 'enrichment',
            minPercent, req.session.user.id]
        );
        if (!updated.rowCount) throw new Error('Course can no longer be edited because its review status changed.');
        await client.query('DELETE FROM learning_course_lessons WHERE course_id = $1', [editingId]);
      } else {
        const course = await client.query(
          `INSERT INTO learning_courses (author_id, title, description, category, subject_id, curriculum_item_id,
            grade_min, grade_max, difficulty, duration_minutes, course_kind, certificate_enabled, certificate_min_percent, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,TRUE,$12,'pending_review') RETURNING id`,
          [req.session.user.id, title, description, category, subjectId, curriculumItemId, gradeMin, gradeMax,
            difficulty, duration, req.body.course_kind === 'curriculum_support' ? 'curriculum_support' : 'enrichment',
            minPercent]
        );
        id = course.rows[0].id;
      }
      for (const [index, lesson] of lessonRecords.entries()) {
        const insertedLesson = await client.query(
          `INSERT INTO learning_course_lessons (course_id, curriculum_item_id, title, content, youtube_video_id, youtube_reviewed_by,
            youtube_reviewed_at, estimated_minutes, position, required)
           VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $6::uuid IS NOT NULL THEN NOW() ELSE NULL END,$7,$8,$9) RETURNING id`,
          [id, curriculumItemId, lesson.title, lesson.content, lesson.youtubeVideoId,
            lesson.youtubeVideoId && lesson.youtubeReviewed ? req.session.user.id : null,
            lesson.estimated, index + 1, lesson.required]
        );
        for (const [exerciseIndex, exercise] of lesson.exercises.entries()) {
          const insertedExercise = await client.query(
            `INSERT INTO learning_exercises (lesson_id, position, prompt, question_type, options, marks)
             VALUES ($1,$2,$3,$4,$5::jsonb,$6) RETURNING id`,
            [insertedLesson.rows[0].id, exerciseIndex + 1, exercise.prompt, exercise.type, JSON.stringify(exercise.options), exercise.marks]
          );
          await client.query(
            `INSERT INTO learning_exercise_answer_keys (exercise_id, accepted_answers, explanation) VALUES ($1,$2::jsonb,$3)`,
            [insertedExercise.rows[0].id, JSON.stringify(exercise.acceptedAnswers), exercise.explanation]
          );
        }
      }
      return id;
    });
    try { await notifyRoles(REVIEW_ROLES, 'learning', `${editingId ? 'Course updated and resubmitted for review' : 'Course submitted for review'}: ${title}`, req.session.user.id); }
    catch (error) { console.warn('Course saved but reviewer notification failed:', error.message); }
    try {
      await logAudit(req.session.user.id, editingId ? 'UPDATE_LEARNING_COURSE' : 'SUBMIT_LEARNING_COURSE', 'learning_courses', courseId,
        editingId ? { status: 'pending_review' } : null, { title, status: 'pending_review' });
    } catch (error) { console.warn('Course saved but audit logging failed:', error.message); }
    return res.redirect(`/learning/courses/manage?success=${editingId ? 'updated' : 'submitted'}`);
  } catch (error) { next(error); }
}

router.post('/courses', requireRole(...AUTHOR_ROLES), (req, res, next) => saveCourse(req, res, next));
router.post('/courses/:id/edit', requireRole(...AUTHOR_ROLES), (req, res, next) => saveCourse(req, res, next, req.params.id));

router.post('/courses/:id/approve', requireRole(...REVIEW_ROLES), async (req, res, next) => {
  try {
    const course = await queryOne('SELECT id, title, author_id FROM learning_courses WHERE id = $1 AND status = \'pending_review\' AND author_id <> $2', [req.params.id, req.session.user.id]);
    if (!course) return res.status(404).render('error.njk', { title: 'Course not found', code: 404, message: 'This course is not awaiting review.' });
    await query("UPDATE learning_courses SET status = 'published', published_at = NOW(), updated_at = NOW() WHERE id = $1", [course.id]);
    try { await createNotification(course.author_id, 'learning', `Your course is approved and published: ${course.title}`); }
    catch (error) { console.warn('Course published but author notification failed:', error.message); }
    try { await logAudit(req.session.user.id, 'APPROVE_LEARNING_COURSE', 'learning_courses', course.id, { status: 'pending_review' }, { status: 'published' }); }
    catch (error) { console.warn('Course published but audit logging failed:', error.message); }
    return res.redirect('/learning/courses/manage?success=published');
  } catch (error) { next(error); }
});

router.get('/courses/:id', async (req, res, next) => {
  try {
    const course = await queryOne(
      `SELECT course.*, subject.name AS subject_name FROM learning_courses course
       LEFT JOIN subjects subject ON subject.id = course.subject_id WHERE course.id = $1`, [req.params.id]
    );
    if (!course) return res.status(404).render('error.njk', { title: 'Course not found', code: 404, message: 'This course is unavailable.' });
    const learner = req.session.user.role === 'learner' ? await getLearner(req.session.user.id) : null;
    const isAuthor = course.author_id === req.session.user.id;
    const reviewer = REVIEW_ROLES.includes(req.session.user.role);
    if (course.status !== 'published' && !isAuthor && !reviewer) return res.status(404).render('error.njk', { title: 'Course not found', code: 404, message: 'This course is unavailable.' });
    const canEditCourse = isAuthor && course.status === 'pending_review'
      && !((await queryOne(
        'SELECT EXISTS (SELECT 1 FROM learning_course_enrollments WHERE course_id = $1) AS enrolled',
        [course.id]
      )).enrolled);
    if (learner) {
      const learnerGrade = Number(learner.grade);
      const courseMinBand = learnerBand(course.grade_min);
      const courseMaxBand = learnerBand(course.grade_max);
      if (!courseMinBand || !courseMaxBand || courseMinBand.key !== courseMaxBand.key
        || learnerBand(learnerGrade)?.key !== courseMinBand.key) {
        return res.status(403).render('error.njk', { title: 'Course not available for your grade', code: 403, message: 'This course is available only to learners in its class group.' });
      }
    }
    const enrollment = learner ? await queryOne(
      `SELECT enrollment.*, certificate.certificate_code FROM learning_course_enrollments enrollment
       LEFT JOIN learning_course_certificates certificate ON certificate.enrollment_id = enrollment.id
       WHERE enrollment.course_id = $1 AND enrollment.learner_id = $2`, [course.id, learner.id]
    ) : null;
    const canViewInsights = isAuthor || reviewer;
    const [lessons, courseInsights] = await Promise.all([
      queryAll(
        `SELECT lesson.id, lesson.title, lesson.position, lesson.estimated_minutes, lesson.required,
                progress.completed_at, (SELECT COUNT(*)::int FROM learning_exercises exercise WHERE exercise.lesson_id = lesson.id) AS exercise_count
         FROM learning_course_lessons lesson LEFT JOIN learning_lesson_progress progress
           ON progress.lesson_id = lesson.id AND progress.enrollment_id = $2
         WHERE lesson.course_id = $1 ORDER BY lesson.position`, [course.id, enrollment?.id || null]
      ),
      canViewInsights ? queryAll(
        `WITH latest_practice AS (
           SELECT DISTINCT ON (attempt.learner_id, attempt.lesson_id)
                  attempt.learner_id, attempt.lesson_id, attempt.percentage
           FROM learning_exercise_attempts attempt
           JOIN learning_course_lessons course_lesson ON course_lesson.id = attempt.lesson_id
           WHERE course_lesson.course_id = $1
           ORDER BY attempt.learner_id, attempt.lesson_id, attempt.created_at DESC, attempt.id DESC
         )
         SELECT lesson.id AS lesson_id, lesson.title AS lesson_title,
                COALESCE(item.item_text, lesson.title) AS outcome_text,
                COUNT(practice.learner_id)::int AS learner_count,
                ROUND(AVG(practice.percentage), 1) AS average_percentage,
                COUNT(practice.learner_id) FILTER (WHERE practice.percentage < 50)::int AS needs_support_learners,
                COUNT(practice.learner_id) FILTER (WHERE practice.percentage >= 75)::int AS strong_learners
         FROM learning_course_lessons lesson
         JOIN learning_courses course ON course.id = lesson.course_id
         LEFT JOIN curriculum_items item
           ON item.id = COALESCE(lesson.curriculum_item_id, course.curriculum_item_id)
         LEFT JOIN latest_practice practice ON practice.lesson_id = lesson.id
         WHERE lesson.course_id = $1
         GROUP BY lesson.id, lesson.title, item.item_text
         HAVING COUNT(practice.learner_id) > 0
         ORDER BY lesson.position`, [course.id]
      ) : Promise.resolve([])
    ]);
    const completedCount = lessons.filter(lesson => lesson.completed_at).length;
    const completion = lessons.length ? Math.round(completedCount * 100 / lessons.length) : 0;
    const streak = learner ? await getLearningStreak(learner.id) : 0;
    return res.render('learning/course-detail.njk', {
      title: course.title, course, lessons, learner, enrollment, completion, streak,
      isAuthor, canReview: reviewer && course.status === 'pending_review',
      canEditCourse,
      canViewInsights, courseInsights
    });
  } catch (error) { next(error); }
});

router.post('/courses/:id/enroll', requireRole('learner'), async (req, res, next) => {
  try {
    const learner = await getLearner(req.session.user.id);
    const course = await queryOne('SELECT id, grade_min, grade_max FROM learning_courses WHERE id = $1 AND status = \'published\'', [req.params.id]);
    if (!learner || !course) return res.status(404).render('error.njk', { title: 'Course not found', code: 404, message: 'This course is unavailable.' });
    const courseMinBand = learnerBand(course.grade_min);
    const courseMaxBand = learnerBand(course.grade_max);
    if (!courseMinBand || !courseMaxBand || courseMinBand.key !== courseMaxBand.key
      || learnerBand(learner.grade)?.key !== courseMinBand.key) return res.status(403).render('error.njk', { title: 'Course not available', code: 403, message: 'This course is outside your class group.' });
    const enrollment = await transaction(async client => {
      const saved = await client.query(
        `INSERT INTO learning_course_enrollments (course_id, learner_id, last_accessed_at)
         VALUES ($1,$2,NOW()) ON CONFLICT (course_id, learner_id) DO UPDATE SET
           status = CASE WHEN learning_course_enrollments.status = 'withdrawn' THEN 'active'
                         ELSE learning_course_enrollments.status END,
           last_accessed_at = NOW()
         RETURNING id`, [course.id, learner.id]
      );
      await recordActivity(client, learner.id, 'course_enrollment', course.id);
      return saved.rows[0].id;
    });
    await logAudit(req.session.user.id, 'ENROLL_FREE_COURSE', 'learning_course_enrollments', enrollment, null, { course_id: course.id });
    return res.redirect(`/learning/courses/${course.id}`);
  } catch (error) { next(error); }
});

router.post('/courses/:id/withdraw', requireRole('learner'), async (req, res, next) => {
  return res.status(403).render('error.njk', {
    title: 'Course completion required',
    code: 403,
    message: 'Course withdrawal is not available. Complete the required lessons to finish your course.'
  });
});

router.get('/courses/:courseId/lessons/:lessonId', async (req, res, next) => {
  try {
    const lesson = await queryOne(
      `SELECT lesson.*, course.title AS course_title, course.id AS course_id, course.author_id,
              course.status AS course_status, course.certificate_min_percent,
              enrollment.id AS enrollment_id, enrollment.learner_id
       FROM learning_course_lessons lesson JOIN learning_courses course ON course.id = lesson.course_id
       LEFT JOIN learning_course_enrollments enrollment ON enrollment.course_id = course.id
         AND enrollment.learner_id = (SELECT id FROM learners WHERE user_id = $3 AND status = 'active') AND enrollment.status = 'active'
       WHERE lesson.id = $2 AND course.id = $1`, [req.params.courseId, req.params.lessonId, req.session.user.id]
    );
    const learner = req.session.user.role === 'learner' ? await getLearner(req.session.user.id) : null;
    const isAuthor = lesson?.author_id === req.session.user.id;
    const reviewer = REVIEW_ROLES.includes(req.session.user.role);
    if (!lesson || (lesson.course_status !== 'published' && !isAuthor && !reviewer) || (req.session.user.role === 'learner' && !lesson.enrollment_id)) {
      return res.status(404).render('error.njk', { title: 'Lesson unavailable', code: 404, message: 'Enrol in this course to open its lessons.' });
    }
    const [exercises, progressRow] = await Promise.all([
      queryAll('SELECT id, position, prompt, question_type, options, marks FROM learning_exercises WHERE lesson_id = $1 ORDER BY position', [lesson.id]),
      lesson.enrollment_id ? queryOne('SELECT completed_at, last_position_seconds FROM learning_lesson_progress WHERE enrollment_id = $1 AND lesson_id = $2', [lesson.enrollment_id, lesson.id]) : null
    ]);
    const progress = progressRow || { completed_at: null };
    const practiceResult = req.session.learningPracticeResult || null;
    delete req.session.learningPracticeResult;
    if (lesson.enrollment_id) await transaction(async client => {
      await client.query(
        `INSERT INTO learning_lesson_progress (enrollment_id, lesson_id) VALUES ($1,$2)
         ON CONFLICT (enrollment_id, lesson_id) DO NOTHING`, [lesson.enrollment_id, lesson.id]
      );
      await client.query('UPDATE learning_course_enrollments SET last_accessed_at = NOW() WHERE id = $1', [lesson.enrollment_id]);
      await recordActivity(client, learner.id, 'lesson_started', lesson.course_id);
    });
    const answerRows = exercises.length ? await authQuery(
      'SELECT exercise_id, accepted_answers, explanation FROM learning_exercise_answer_keys WHERE exercise_id = ANY($1::uuid[])',
      [exercises.map(exercise => exercise.id)]
    ) : { rows: [] };
    const answerKeys = new Map(answerRows.rows.map(row => [row.exercise_id, row]));
    const practiceFeedback = practiceResult ? new Map(practiceResult.feedback.map(item => [item.id, item])) : new Map();
    for (const exercise of exercises) exercise.feedback = practiceFeedback.get(exercise.id) || null;
    return res.render('learning/lesson.njk', { title: lesson.title, lesson, exercises, progress, learner, isAuthor, canReview: reviewer && lesson.course_status === 'pending_review', siteOrigin: `${req.protocol}://${req.get('host')}`, practiceResult });
  } catch (error) { next(error); }
});

router.post('/courses/:courseId/lessons/:lessonId/complete', requireRole('learner'), async (req, res, next) => {
  try {
    const learner = await getLearner(req.session.user.id);
    const context = learner ? await queryOne(
      `SELECT lesson.id, lesson.course_id, course.certificate_min_percent, course.certificate_enabled,
              enrollment.id AS enrollment_id, enrollment.learner_id
       FROM learning_course_lessons lesson JOIN learning_courses course ON course.id = lesson.course_id
       JOIN learning_course_enrollments enrollment ON enrollment.course_id = course.id AND enrollment.learner_id = $3 AND enrollment.status = 'active'
       WHERE course.id = $1 AND lesson.id = $2 AND course.status = 'published'`, [req.params.courseId, req.params.lessonId, learner.id]
    ) : null;
    if (!context) return res.sendStatus(404);
    const exercises = await queryOne('SELECT COUNT(*)::int AS count FROM learning_exercises WHERE lesson_id = $1', [context.id]);
    if (exercises.count) {
      const attempt = await queryOne('SELECT MAX(percentage) AS best FROM learning_exercise_attempts WHERE learner_id = $1 AND lesson_id = $2', [learner.id, context.id]);
      if (attempt?.best == null || Number(attempt.best) < Number(context.certificate_min_percent)) return res.redirect(`/learning/courses/${context.course_id}/lessons/${context.id}?error=practice-required`);
    }
    let awarded = false;
    await transaction(async client => {
      await client.query(
        `INSERT INTO learning_lesson_progress (enrollment_id, lesson_id, completed_at)
         VALUES ($1,$2,NOW()) ON CONFLICT (enrollment_id, lesson_id) DO UPDATE SET completed_at = COALESCE(learning_lesson_progress.completed_at, NOW())`, [context.enrollment_id, context.id]
      );
      await recordActivity(client, learner.id, 'lesson_completed', context.course_id);
      awarded = await refreshCourseCompletion(
        client,
        { id: context.enrollment_id, learner_id: learner.id },
        { id: context.course_id, certificate_min_percent: context.certificate_min_percent, certificate_enabled: context.certificate_enabled }
      );
    });
    if (awarded) await createNotification(req.session.user.id, 'learning', 'You earned a course completion certificate.');
    return res.redirect(`/learning/courses/${context.course_id}?success=${awarded ? 'completed' : 'lesson-completed'}`);
  } catch (error) { next(error); }
});

router.post('/courses/:courseId/lessons/:lessonId/practice', requireRole('learner'), async (req, res, next) => {
  try {
    const learner = await getLearner(req.session.user.id);
    const enrollment = learner ? await queryOne(
      `SELECT enrollment.id, enrollment.learner_id, lesson.id AS lesson_id, lesson.course_id
       FROM learning_course_enrollments enrollment JOIN learning_course_lessons lesson ON lesson.course_id = enrollment.course_id
       JOIN learning_courses course ON course.id = enrollment.course_id
       WHERE enrollment.course_id = $1 AND lesson.id = $2 AND enrollment.learner_id = $3
         AND enrollment.status = 'active' AND course.status = 'published'`, [req.params.courseId, req.params.lessonId, learner.id]
    ) : null;
    if (!enrollment) return res.sendStatus(404);
    let answers;
    try { answers = JSON.parse(req.body.answers_json || '{}'); } catch { return res.redirect(`/learning/courses/${req.params.courseId}/lessons/${req.params.lessonId}?error=answers`); }
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return res.sendStatus(400);
    const exercises = await queryAll(
      `SELECT exercise.id, exercise.question_type, exercise.marks
       FROM learning_exercises exercise WHERE exercise.lesson_id = $1 ORDER BY exercise.position`, [enrollment.lesson_id]
    );
    const answerRows = exercises.length ? await authQuery(
      'SELECT exercise_id, accepted_answers FROM learning_exercise_answer_keys WHERE exercise_id = ANY($1::uuid[])',
      [exercises.map(item => item.id)]
    ) : { rows: [] };
    const answerMap = new Map(answerRows.rows.map(row => [row.exercise_id, row.accepted_answers]));
    for (const exercise of exercises) exercise.accepted_answers = answerMap.get(exercise.id) || [];
    if (!exercises.length || Object.keys(answers).some(id => !exercises.some(exercise => exercise.id === id))) return res.sendStatus(400);
    const grade = gradeObjectiveQuestions(exercises, answers);
    if (!grade.gradable || !grade.complete) return res.redirect(`/learning/courses/${enrollment.course_id}/lessons/${enrollment.lesson_id}?error=complete-practice`);
    const feedback = exercises.map(exercise => ({
      id: exercise.id,
      correct: exercise.accepted_answers.some(answer => normalizeAnswer(answer) === normalizeAnswer(answers[exercise.id]))
    }));
    await transaction(async client => {
      await client.query(
        `INSERT INTO learning_exercise_attempts (learner_id, lesson_id, answers, score, max_marks, percentage)
         VALUES ($1,$2,$3::jsonb,$4,$5,$6)`,
        [learner.id, enrollment.lesson_id, JSON.stringify(answers), grade.score, grade.maxMarks, Math.round(grade.score / grade.maxMarks * 10000) / 100]
      );
      await recordActivity(client, learner.id, 'practice', enrollment.course_id);
    });
    const response = await authQuery(
      `SELECT exercise_id, explanation FROM learning_exercise_answer_keys WHERE exercise_id = ANY($1::uuid[])`, [exercises.map(item => item.id)]
    );
    const explanations = new Map(response.rows.map(item => [item.exercise_id, item.explanation]));
    req.session.learningPracticeResult = { score: grade.score, maxMarks: grade.maxMarks, feedback: feedback.map(item => ({ ...item, explanation: explanations.get(item.id) || '' })) };
    return res.redirect(`/learning/courses/${enrollment.course_id}/lessons/${enrollment.lesson_id}?success=practice-saved`);
  } catch (error) { next(error); }
});

async function getLearnerCertificate(userId, code) {
  const learner = await getLearner(userId);
  if (!learner) return null;
  return queryOne(
    `SELECT certificate.certificate_code, certificate.awarded_at, course.title AS course_title,
            learner.full_name, course.category
     FROM learning_course_certificates certificate JOIN learning_courses course ON course.id = certificate.course_id
     JOIN learners learner ON learner.id = certificate.learner_id
     WHERE certificate.certificate_code = $1 AND certificate.learner_id = $2`,
    [code, learner.id]
  );
}

router.get('/certificates/:code', requireRole('learner'), async (req, res, next) => {
  try {
    const certificate = await getLearnerCertificate(req.session.user.id, req.params.code);
    if (!certificate) return res.sendStatus(404);
    return res.render('learning/certificate.njk', { title: 'Course certificate', certificate });
  } catch (error) { next(error); }
});

router.get('/certificates/:code/download', requireRole('learner'), async (req, res, next) => {
  const startedAt = performance.now();
  res.once('finish', () => {
    const outcome = res.statusCode < 400 ? 'success' : 'error';
    metric('learning.certificates.downloaded', 1, { outcome });
    metric('learning.certificates.download.duration_ms', performance.now() - startedAt, { outcome });
  });
  try {
    const certificate = await getLearnerCertificate(req.session.user.id, req.params.code);
    if (!certificate) return res.sendStatus(404);

    const safeCode = certificate.certificate_code.replace(/[^A-Z0-9_-]/gi, '');
    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${SCHOOL.abbreviation.toLowerCase()}-certificate-${safeCode}.pdf"`
    });

    const document = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 56 });
    document.pipe(res);
    document.lineWidth(2).strokeColor('navy').rect(32, 32, 778, 531).stroke();
    document.lineWidth(1).strokeColor('darkgoldenrod').rect(42, 42, 758, 511).stroke();
    if (SCHOOL_LOGO_PATH && fs.existsSync(SCHOOL_LOGO_PATH)) document.image(SCHOOL_LOGO_PATH, 388, 55, { fit: [64, 64] });
    document.font('Times-Bold').fontSize(15).fillColor('navy').text(SCHOOL.name.toUpperCase(), 70, 105, { align: 'center' });
    document.font('Times-Roman').fontSize(11).fillColor('black').text(SCHOOL.address, 70, 128, { align: 'center' });
    document.font('Times-Bold').fontSize(34).text('Certificate of Completion', 70, 155, { align: 'center' });
    document.font('Times-Roman').fontSize(18).fillColor('black').text('This certificate is awarded to', 70, 225, { align: 'center' });
    document.font('Times-Bold').fontSize(30).fillColor('navy').text(certificate.full_name, 70, 265, { align: 'center' });
    document.font('Times-Roman').fontSize(18).fillColor('black')
      .text('for completing the independent learning course', 70, 325, { align: 'center' });
    document.font('Times-Bold').fontSize(22).fillColor('navy').text(certificate.course_title, 90, 365, { align: 'center' });
    document.font('Times-Roman').fontSize(14).fillColor('black')
      .text(`${certificate.category} · Awarded ${new Date(certificate.awarded_at).toLocaleDateString('en-GB')}`, 70, 420, { align: 'center' });
    document.font('Times-Roman').fontSize(11).fillColor('black')
      .text(`Certificate ${certificate.certificate_code}`, 70, 475, { align: 'center' });
    document.end();
  } catch (error) { next(error); }
});

module.exports = router;
