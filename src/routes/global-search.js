'use strict';

const express = require('express');
const { metric } = require('@vercel/functions');
const { queryAll } = require('../db/connection');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
const LEARNER_DIRECTORY_ROLES = [
  'developer', 'director', 'head_teacher', 'deputy', 'senior_teacher',
  'secretary', 'accountant', 'teacher'
];
const LIBRARY_ROLES = ['deputy', 'director', 'teacher', 'senior_teacher'];

router.get('/', requireAuth, async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  try {
    const term = String(req.query.q || '').trim();
    res.set('Cache-Control', 'private, no-store');
    if (term.length < 2) {
      outcome = 'short_query';
      return res.json({ results: [] });
    }
    if (term.length > 80) {
      outcome = 'invalid_query';
      return res.status(400).json({ error: 'Search text must be 80 characters or fewer.' });
    }

    const role = req.session.user.role;
    const isDirectoryStaff = LEARNER_DIRECTORY_ROLES.includes(role);
    const scopedTeacher = ['teacher', 'senior_teacher'].includes(role);
    const parts = [];
    const params = isDirectoryStaff
      ? [term, scopedTeacher, req.session.user.id]
      : [term];
    const containsTerm = column => `POSITION(LOWER($1) IN LOWER(COALESCE(${column}, ''))) > 0`;

    parts.push(
      `SELECT 'Course'::text AS category, course.title::text AS label,
              course.category::text AS detail, ('/learning/courses/' || course.id)::text AS href
       FROM learning_courses course
       WHERE course.status = 'published' AND ${containsTerm('course.title')}
       ORDER BY course.title LIMIT 4`
    );

    if (isDirectoryStaff) {
      parts.push(
        `SELECT 'Learner'::text AS category, learner.full_name::text AS label,
                concat_ws(' · ', learner.admission_no, class.name)::text AS detail,
                ('/learners/' || learner.id)::text AS href
         FROM learners learner
         LEFT JOIN classes class ON class.id = learner.class_id
         WHERE learner.status = 'active'
           AND ($2::boolean = FALSE OR class.class_teacher_id = $3
             OR EXISTS (SELECT 1 FROM class_subjects assignment
                        WHERE assignment.class_id = learner.class_id AND assignment.teacher_id = $3))
           AND (${containsTerm('learner.full_name')} OR ${containsTerm('learner.admission_no')})
         ORDER BY learner.full_name LIMIT 5`
      );
      parts.push(
        `SELECT 'Class'::text AS category, class.name::text AS label,
                ('Grade ' || class.grade)::text AS detail,
                ('/classes/' || class.id)::text AS href
         FROM classes class
         WHERE ($2::boolean = FALSE OR class.class_teacher_id = $3
           OR EXISTS (SELECT 1 FROM class_subjects assignment
                      WHERE assignment.class_id = class.id AND assignment.teacher_id = $3))
           AND (${containsTerm('class.name')} OR ${containsTerm('class.grade::text')})
         ORDER BY class.grade, class.name LIMIT 4`
      );
      parts.push(
        `SELECT 'Staff'::text AS category, profile.full_name::text AS label,
                replace(profile.role, '_', ' ')::text AS detail,
                ('/staff/' || profile.id)::text AS href
         FROM profiles profile
         WHERE profile.status = 'active' AND profile.role NOT IN ('learner', 'parent')
           AND (${containsTerm('profile.full_name')} OR ${containsTerm('profile.username')})
         ORDER BY profile.full_name LIMIT 4`
      );
      parts.push(
        `SELECT 'Examination'::text AS category, exam.name::text AS label,
                concat('Term ', exam.term, ' · ', exam.year)::text AS detail,
                '/exams'::text AS href
         FROM exams exam
         WHERE ($2::boolean = FALSE OR exam.status = 'active')
           AND ${containsTerm('exam.name')}
         ORDER BY exam.year DESC, exam.term DESC LIMIT 3`
      );
      parts.push(
        `SELECT 'Curriculum'::text AS category, scheme.title::text AS label,
                concat(scheme.subject, ' · Grade ', scheme.grade)::text AS detail,
                '/curriculum/assistant'::text AS href
         FROM curriculum_schemes scheme
         WHERE scheme.status = 'active'
           AND (${containsTerm('scheme.title')} OR ${containsTerm('scheme.subject')})
         ORDER BY scheme.grade, scheme.subject LIMIT 4`
      );
      if (LIBRARY_ROLES.includes(role)) {
        parts.push(
          `SELECT 'Library book'::text AS category, book.title::text AS label,
                  COALESCE(book.author, 'School library')::text AS detail,
                  '/library'::text AS href
           FROM library_books book
           WHERE ${containsTerm('book.title')} OR ${containsTerm('book.author')}
           ORDER BY book.title LIMIT 4`
        );
      }
    } else if (role === 'parent' || role === 'learner') {
      parts.push(
        `SELECT 'Examination'::text AS category, exam.name::text AS label,
                concat('Term ', exam.term, ' · ', exam.year)::text AS detail,
                '/exams/my-results'::text AS href
         FROM exams exam
         WHERE exam.status = 'active' AND ${containsTerm('exam.name')}
         ORDER BY exam.year DESC, exam.term DESC LIMIT 3`
      );
    }

    if (['director', 'developer'].includes(role)) {
      parts.push(
        `SELECT 'Parent or guardian'::text AS category, guardian.full_name::text AS label,
                COALESCE(guardian.relationship, 'Parent / guardian')::text AS detail,
                ('/learners/parents/guardian/' || guardian.id)::text AS href
         FROM guardians guardian
         WHERE ${containsTerm('guardian.full_name')}
         ORDER BY guardian.full_name LIMIT 4`
      );
    }

    const results = await queryAll(
      `SELECT category, label, detail, href
       FROM (${parts.map(part => `(${part})`).join('\nUNION ALL\n')}) school_search
       ORDER BY CASE category
         WHEN 'Learner' THEN 1 WHEN 'Parent or guardian' THEN 2 WHEN 'Staff' THEN 3
         WHEN 'Class' THEN 4 WHEN 'Examination' THEN 5 WHEN 'Course' THEN 6
         WHEN 'Curriculum' THEN 7 ELSE 8 END, label
       LIMIT 12`,
      params
    );
    outcome = 'success';
    return res.json({ results });
  } catch (error) {
    return next(error);
  } finally {
    metric('global_search.requests', 1, { outcome });
    metric('global_search.duration_ms', performance.now() - startedAt, { outcome });
  }
});

module.exports = router;
