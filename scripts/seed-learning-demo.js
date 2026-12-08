#!/usr/bin/env node
'use strict';

require('dotenv').config({ path: '.env.local' });

const { Pool } = require('pg');
const { CURRENT_SCHOOL_YEAR } = require('../src/lib/school-year');

async function seedLearningDemo() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Demo fixtures are disabled in production.');
  }
  if (process.env.ALLOW_DEMO_SEED !== 'true') {
    throw new Error('Set ALLOW_DEMO_SEED=true only for a disposable local development database.');
  }

  const connectionString = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:54322/postgres';
  const databaseUrl = new URL(connectionString);
  if (!['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname)) {
    throw new Error('Learning demo fixtures can only be seeded into a local database.');
  }

  const pool = new Pool({ connectionString });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const targetResult = await client.query(
      `SELECT teacher.id AS teacher_id, deputy.id AS deputy_id,
              class.id AS class_id, class.grade, subject.id AS subject_id,
              learner.id AS learner_id, outcome.id AS outcome_id
       FROM profiles teacher
       JOIN classes class ON (
         class.class_teacher_id = teacher.id
         OR EXISTS (
           SELECT 1 FROM class_subjects scoped
           WHERE scoped.class_id = class.id AND scoped.teacher_id = teacher.id
         )
       )
       JOIN class_subjects assignment ON assignment.class_id = class.id
       JOIN subjects subject ON subject.id = assignment.subject_id
       JOIN learners learner
         ON learner.class_id = class.id AND learner.status = 'active' AND learner.user_id IS NOT NULL
       LEFT JOIN profiles deputy ON deputy.username = 'deputy' AND deputy.status = 'active'
       LEFT JOIN LATERAL (
         SELECT item.id
         FROM curriculum_items item
         WHERE item.grade = class.grade AND lower(item.subject) = lower(subject.name)
           AND item.item_type = 'outcome' AND item.approved_at IS NOT NULL AND item.superseded_at IS NULL
         ORDER BY item.item_text LIMIT 1
       ) outcome ON TRUE
       WHERE teacher.username = 'teacher' AND teacher.role IN ('teacher', 'senior_teacher')
         AND teacher.status = 'active'
         AND class.grade BETWEEN 3 AND 9
         AND (assignment.teacher_id = teacher.id OR class.class_teacher_id = teacher.id)
       ORDER BY CASE WHEN lower(subject.name) = 'mathematics' THEN 0 ELSE 1 END,
                class.grade, class.name, learner.id
       LIMIT 1`
    );
    const target = targetResult.rows[0];
    if (!target || !target.deputy_id) {
      throw new Error('A seeded teacher, deputy, class assignment, and active learner are required.');
    }

    const termResult = await client.query(
      `SELECT term FROM school_academic_terms
       WHERE starts_on <= (NOW() AT TIME ZONE 'Africa/Nairobi')::date
         AND ends_on >= (NOW() AT TIME ZONE 'Africa/Nairobi')::date
       ORDER BY school_year DESC, term DESC LIMIT 1`
    );
    const term = Number(termResult.rows[0]?.term || 1);
    const assignmentTitle = 'Demo: Fractions auto-marked practice';
    const existingAssignment = await client.query(
      'SELECT id FROM learning_assignments WHERE teacher_id = $1 AND title = $2 LIMIT 1',
      [target.teacher_id, assignmentTitle]
    );
    let assignmentId = existingAssignment.rows[0]?.id;
    if (assignmentId) {
      await client.query(
        `UPDATE learning_assignments SET class_id = $2, subject_id = $3, curriculum_item_id = $4,
          instructions = $5, assignment_type = 'homework', academic_year = $6, term = $7,
          max_marks = 2, auto_mark = TRUE, status = 'published', results_release = 'immediate',
          published_at = COALESCE(published_at, NOW()), updated_at = NOW()
         WHERE id = $1`,
        [assignmentId, target.class_id, target.subject_id, target.outcome_id,
          'Choose the correct equivalent fraction. Your answer is marked automatically.',
          CURRENT_SCHOOL_YEAR, term]
      );
    } else {
      const assignmentResult = await client.query(
        `INSERT INTO learning_assignments
          (teacher_id, class_id, subject_id, curriculum_item_id, title, instructions,
           assignment_type, academic_year, term, max_marks, auto_mark, status, results_release, published_at)
         VALUES ($1,$2,$3,$4,$5,$6,'homework',$7,$8,2,TRUE,'published','immediate',NOW())
         RETURNING id`,
        [target.teacher_id, target.class_id, target.subject_id, target.outcome_id, assignmentTitle,
          'Choose the correct equivalent fraction. Your answer is marked automatically.',
          CURRENT_SCHOOL_YEAR, term]
      );
      assignmentId = assignmentResult.rows[0].id;
    }

    const assignmentQuestion = await client.query(
      `INSERT INTO learning_assignment_questions (assignment_id, position, prompt, question_type, options, marks)
       VALUES ($1,1,'Which fraction is equal to one half?','multiple_choice',$2::jsonb,2)
       ON CONFLICT (assignment_id, position) DO UPDATE SET
         prompt = EXCLUDED.prompt, question_type = EXCLUDED.question_type,
         options = EXCLUDED.options, marks = EXCLUDED.marks
       RETURNING id`,
      [assignmentId, JSON.stringify(['2/4', '1/3', '3/4'])]
    );
    await client.query(
      `INSERT INTO learning_assignment_answer_keys (question_id, accepted_answers, explanation)
       VALUES ($1,$2::jsonb,'Two quarters simplify to one half.')
       ON CONFLICT (question_id) DO UPDATE SET
         accepted_answers = EXCLUDED.accepted_answers, explanation = EXCLUDED.explanation`,
      [assignmentQuestion.rows[0].id, JSON.stringify(['2/4'])]
    );
    await client.query(
      `INSERT INTO learning_assignment_recipients (assignment_id, learner_id)
       SELECT $1, learner.id FROM learners learner
       WHERE learner.class_id = $2 AND learner.status = 'active' AND learner.user_id IS NOT NULL
       ON CONFLICT (assignment_id, learner_id) DO NOTHING`,
      [assignmentId, target.class_id]
    );

    const demoAssignmentAnswers = JSON.stringify({ [assignmentQuestion.rows[0].id]: '2/4' });
    const demoSubmission = await client.query(
      `INSERT INTO learning_submissions
        (assignment_id, learner_id, answers, status, submitted_at)
       VALUES ($1, $2, $3::jsonb, 'auto_marked', NOW())
       ON CONFLICT (assignment_id, learner_id) DO NOTHING
       RETURNING id, version`,
      [assignmentId, target.learner_id, demoAssignmentAnswers]
    );
    if (demoSubmission.rows[0]) {
      const submission = demoSubmission.rows[0];
      await client.query(
        `INSERT INTO learning_submission_versions (submission_id, version, answer_text, answers)
         VALUES ($1, $2, '', $3::jsonb)
         ON CONFLICT (submission_id, version) DO NOTHING`,
        [submission.id, submission.version, demoAssignmentAnswers]
      );
      await client.query(
        `INSERT INTO learning_assignment_results
          (submission_id, learner_id, assignment_id, class_id, subject_id, curriculum_item_id,
           version, academic_year, term, score, max_marks, percentage, feedback, marking_method, marked_by)
         SELECT $1, $2, assignment.id, assignment.class_id, assignment.subject_id,
                assignment.curriculum_item_id, $3, assignment.academic_year, assignment.term,
                2, 2, 100, 'DEMO: Correct answer; equivalent fractions represent the same value.',
                'automatic', assignment.teacher_id
         FROM learning_assignments assignment
         WHERE assignment.id = $4
         ON CONFLICT (submission_id, version) DO NOTHING`,
        [submission.id, target.learner_id, submission.version, assignmentId]
      );
    }

    const bankItem = await client.query(
      `SELECT id FROM learning_question_bank_items
       WHERE teacher_id = $1 AND subject_id = $2 AND grade = $3
         AND prompt = 'Which fraction is equal to one half?' LIMIT 1`,
      [target.teacher_id, target.subject_id, target.grade]
    );
    if (!bankItem.rowCount) {
      await client.query(
        `INSERT INTO learning_question_bank_items
          (teacher_id, subject_id, grade, topic, prompt, question_type, options, marks, accepted_answers, explanation)
         VALUES ($1,$2,$3,'Fractions','Which fraction is equal to one half?','multiple_choice',
                 $4::jsonb,2,$5::jsonb,'Two quarters simplify to one half.')`,
        [target.teacher_id, target.subject_id, target.grade,
          JSON.stringify(['2/4', '1/3', '3/4']), JSON.stringify(['2/4'])]
      );
    }

    const courseTitle = 'Demo: Fractions foundations';
    const existingCourse = await client.query(
      'SELECT id FROM learning_courses WHERE author_id = $1 AND title = $2 LIMIT 1',
      [target.teacher_id, courseTitle]
    );
    let courseId = existingCourse.rows[0]?.id;
    if (courseId) {
      await client.query(
        `UPDATE learning_courses SET description = $2, category = 'Mathematics', subject_id = $3,
          curriculum_item_id = $4, grade_min = $5, grade_max = $5, difficulty = 'beginner',
          duration_minutes = 15, course_kind = 'curriculum_support', certificate_enabled = TRUE,
          certificate_min_percent = 60, status = 'published',
          published_at = COALESCE(published_at, NOW()), updated_at = NOW()
         WHERE id = $1`,
        [courseId, 'Review equivalent fractions with a short lesson and an automatically marked practice question.',
          target.subject_id, target.outcome_id, target.grade]
      );
    } else {
      const courseResult = await client.query(
        `INSERT INTO learning_courses
          (author_id, title, description, category, subject_id, curriculum_item_id,
           grade_min, grade_max, difficulty, duration_minutes, course_kind,
           certificate_enabled, certificate_min_percent, status, published_at)
         VALUES ($1,$2,$3,'Mathematics',$4,$5,$6,$6,'beginner',15,'curriculum_support',
                 TRUE,60,'published',NOW())
         RETURNING id`,
        [target.teacher_id, courseTitle, 'Review equivalent fractions with a short lesson and an automatically marked practice question.',
          target.subject_id, target.outcome_id, target.grade]
      );
      courseId = courseResult.rows[0].id;
    }

    const lesson = await client.query(
      `INSERT INTO learning_course_lessons
        (course_id, curriculum_item_id, title, content, estimated_minutes, position, required)
       VALUES ($1,$2,'Equivalent fractions','Equivalent fractions name the same amount. Multiply the numerator and denominator by the same number.',10,1,TRUE)
       ON CONFLICT (course_id, position) DO UPDATE SET
         curriculum_item_id = EXCLUDED.curriculum_item_id, title = EXCLUDED.title,
         content = EXCLUDED.content, estimated_minutes = EXCLUDED.estimated_minutes,
         required = EXCLUDED.required
       RETURNING id`,
      [courseId, target.outcome_id]
    );
    const exercise = await client.query(
      `INSERT INTO learning_exercises (lesson_id, position, prompt, question_type, options, marks)
       VALUES ($1,1,'Which fraction is equivalent to one half?','multiple_choice',$2::jsonb,2)
       ON CONFLICT (lesson_id, position) DO UPDATE SET
         prompt = EXCLUDED.prompt, question_type = EXCLUDED.question_type,
         options = EXCLUDED.options, marks = EXCLUDED.marks
       RETURNING id`,
      [lesson.rows[0].id, JSON.stringify(['1/3', '3/4', '2/4'])]
    );
    await client.query(
      `INSERT INTO learning_exercise_answer_keys (exercise_id, accepted_answers, explanation)
       VALUES ($1,$2::jsonb,'Two quarters simplify to one half.')
       ON CONFLICT (exercise_id) DO UPDATE SET
         accepted_answers = EXCLUDED.accepted_answers, explanation = EXCLUDED.explanation`,
      [exercise.rows[0].id, JSON.stringify(['2/4'])]
    );
    await client.query(
      `INSERT INTO learning_course_enrollments (course_id, learner_id, last_accessed_at)
       VALUES ($1,$2,NOW()) ON CONFLICT (course_id, learner_id) DO UPDATE SET
         status = CASE WHEN learning_course_enrollments.status = 'withdrawn' THEN 'active'
                       ELSE learning_course_enrollments.status END,
         last_accessed_at = NOW()`,
      [courseId, target.learner_id]
    );
    await client.query(
      `INSERT INTO learning_activity_days (learner_id, activity_type, course_id)
       VALUES ($1,'course_enrollment',$2) ON CONFLICT DO NOTHING`,
      [target.learner_id, courseId]
    );
    const demoAnswers = JSON.stringify({ [exercise.rows[0].id]: '1/3' });
    const previousAttempt = await client.query(
      `SELECT id FROM learning_exercise_attempts
       WHERE learner_id = $1 AND lesson_id = $2 AND answers = $3::jsonb LIMIT 1`,
      [target.learner_id, lesson.rows[0].id, demoAnswers]
    );
    if (!previousAttempt.rowCount) {
      await client.query(
        `INSERT INTO learning_exercise_attempts
          (learner_id, lesson_id, answers, score, max_marks, percentage)
         VALUES ($1,$2,$3::jsonb,0,2,0)`,
        [target.learner_id, lesson.rows[0].id, demoAnswers]
      );
    }

    const bookIsbn = 'DEMO-MRS-0001';
    const bookResult = await client.query(
      `INSERT INTO library_books (title, author, isbn, total_copies, created_by)
       SELECT 'Demo: Kenya Primary Mathematics', 'Mary Royal School', $1, 2, $2
       WHERE NOT EXISTS (SELECT 1 FROM library_books WHERE isbn = $1)
       RETURNING id`,
      [bookIsbn, target.deputy_id]
    );
    let bookId = bookResult.rows[0]?.id;
    if (!bookId) {
      const existingBook = await client.query('SELECT id FROM library_books WHERE isbn = $1 LIMIT 1', [bookIsbn]);
      bookId = existingBook.rows[0]?.id;
    }
    if (!bookId) throw new Error('Could not create the demo library book.');
    const existingLoan = await client.query(
      `SELECT id FROM library_book_loans
       WHERE book_id = $1 AND teacher_id = $2
         AND status IN ('awaiting_receipt','issued','return_requested') LIMIT 1`,
      [bookId, target.teacher_id]
    );
    if (!existingLoan.rowCount) {
      await client.query(
        `INSERT INTO library_book_loans (book_id, teacher_id, issued_by)
         VALUES ($1,$2,$3)`,
        [bookId, target.teacher_id, target.deputy_id]
      );
    }

    await client.query('COMMIT');
    console.log('Learning demo ready: one auto-marked assignment, one course with reteaching evidence, one reusable question, and one library loan.');
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    throw error;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

seedLearningDemo().catch((error) => {
  console.error('Learning demo seed failed:', error.message);
  process.exitCode = 1;
});
