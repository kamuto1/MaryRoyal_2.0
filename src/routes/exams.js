const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { query, queryOne, queryAll, transaction } = require('../db/connection');
const { requireAuth, requireRole, logAudit, canAccessClass, hasSubjectGradeAssignment } = require('../middleware/auth');
const { generateMarksTemplate, parseMarksExcel, validateImportRow } = require('../lib/excel');
const { generateTermReportPdf } = require('../lib/term-report-pdf');
const REPORT_DOWNLOAD_ROLES = ['director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary'];

// DEC-054: the Developer has no Examinations access.
router.use((req, res, next) => {
  if (req.session?.user?.role === 'developer') {
    return res.status(403).render('error.njk', {
      title: 'Access Denied', code: 403,
      message: 'Developer accounts cannot open examinations pages.'
    });
  }
  return next();
});

// DEC-054: a teacher may teach marks for a class by class assignment OR by a
// grade-scoped subject allocation created at staff onboarding.
async function canTeach(user, classId, subjectId) {
  if (await canAccessClass(user.id, classId)) return true;
  if (!subjectId) return false;
  const cls = await queryOne('SELECT grade FROM classes WHERE id=$1', [classId]);
  return !!cls && await hasSubjectGradeAssignment(user.id, subjectId, cls.grade);
}

function gradeLabel(grade) {
  if (grade === null || grade === undefined) return 'Unassigned grade';
  return Number(grade) === 0 ? 'PG / PP1 / PP2 (EYE)' : `Grade ${grade}`;
}

function groupMarkTargets(targets) {
  const groups = new Map();
  for (const target of targets) {
    const key = target.grade === null || target.grade === undefined ? 'unassigned' : String(target.grade);
    if (!groups.has(key)) {
      groups.set(key, {
        grade: target.grade,
        label: gradeLabel(target.grade),
        targets: []
      });
    }
    groups.get(key).targets.push(target);
  }
  return [...groups.values()];
}

async function classHasSubject(classId, subjectId, year = getCurrentSchoolYear()) {
  return !!await queryOne(
    `SELECT 1
     FROM classes c
     JOIN subjects s ON s.id = $2
     WHERE c.id = $1
       AND ${curriculumSubjectExists('s', 'c', '$3')}
     LIMIT 1`,
    [classId, subjectId, year]
  );
}

// Memory storage for Excel imports
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB max
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.xlsx' || ext === '.csv') {
      cb(null, true);
    } else {
      cb(new Error('Only Excel (.xlsx) and CSV (.csv) files are supported.'));
    }
  }
});

const { calculateGrade, commentForGrade } = require('../lib/grading');
const { getCurrentSchoolYear } = require('../lib/school-year');
const { guardWizardSubmission, wizardStepResponse } = require('../lib/wizard-progress');
const { curriculumGradesForSection } = require('../lib/school-sections');

function sectionGradesForUser(user) {
  if (!['teacher', 'senior_teacher'].includes(user?.role) || !user.section) return null;
  const grades = curriculumGradesForSection(user.section);
  return grades.length ? grades : null;
}

function isWithinTeacherSection(user, grade) {
  const grades = sectionGradesForUser(user);
  return !grades || grades.includes(Number(grade));
}

function curriculumSubjectExists(subjectAlias = 's', classAlias = 'c', yearParam = '$1') {
  return `EXISTS (
    SELECT 1 FROM curriculum_schemes curriculum
    WHERE curriculum.grade = ${classAlias}.grade
      AND LOWER(BTRIM(curriculum.subject)) = LOWER(BTRIM(${subjectAlias}.name))
      AND curriculum.status IN ('active', 'pending_approval')
      AND curriculum.year = (
        SELECT MAX(available.year) FROM curriculum_schemes available
        WHERE available.grade = ${classAlias}.grade
          AND available.year <= ${yearParam}
          AND available.status IN ('active', 'pending_approval')
      )
  )`;
}

function inferAssessmentStage(name) {
  const value = String(name || '').toLowerCase();
  if (/opening|opener|beginning/.test(value)) return 'opening';
  if (/end[\s_-]*of[\s_-]*term|end[\s_-]*term|final/.test(value)) return 'end_term';
  return 'mid_term';
}

function assessmentStageFromInput(value, label, name) {
  if (value === 'custom') {
    return {
      stage: 'custom',
      label: typeof label === 'string' ? label.trim() : ''
    };
  }
  return {
    stage: ['opening', 'mid_term', 'end_term'].includes(value) ? value : inferAssessmentStage(name),
    label: null
  };
}

/**
 * GET /exams
 * List exams. Accessible to all staff.
 */
router.get('/', requireAuth, requireRole('developer', 'director', 'head_teacher', 'deputy', 'teacher', 'senior_teacher', 'secretary'), async (req, res, next) => {
  try {
    const exams = await queryAll(
      `SELECT e.*, p.full_name AS creator_name,
        (SELECT COUNT(*) FROM marks m WHERE m.exam_id = e.id) AS marks_count,
        (SELECT COUNT(*) FROM rubrics r WHERE r.exam_id = e.id) AS rubrics_count
       FROM exams e
       LEFT JOIN profiles p ON e.created_by = p.id
       WHERE ($1::boolean = FALSE OR e.status = 'active')
       ORDER BY e.year DESC, e.term DESC, e.created_at DESC`
      , [req.session.user.role === 'teacher']
    );

    const isTeacher = req.session.user.role === 'teacher';
    const sectionGrades = sectionGradesForUser(req.session.user);
    const classes = isTeacher
      ? await queryAll(
          `SELECT DISTINCT c.* FROM classes c
           LEFT JOIN class_subjects cs ON cs.class_id = c.id
           WHERE (c.class_teacher_id = $1 OR cs.teacher_id = $1)
             AND ($2::int[] IS NULL OR c.grade = ANY($2::int[]))
           ORDER BY c.grade ASC, c.name ASC`, [req.session.user.id, sectionGrades])
      : sectionGrades
        ? await queryAll(`SELECT * FROM classes WHERE grade = ANY($1::int[]) ORDER BY grade, name`, [sectionGrades])
      : await queryAll(`SELECT * FROM classes ORDER BY grade ASC, name ASC`);
    const subjects = isTeacher
      ? await queryAll(
          `SELECT DISTINCT s.* FROM subjects s
           JOIN class_subjects cs ON cs.subject_id = s.id
           JOIN classes c ON c.id = cs.class_id
           WHERE (cs.teacher_id = $1 OR c.class_teacher_id = $1)
             AND ($2::int[] IS NULL OR c.grade = ANY($2::int[]))
           ORDER BY s.name ASC`, [req.session.user.id, sectionGrades])
      : await queryAll(`SELECT * FROM subjects ORDER BY name ASC`);
    const assignedTargets = await queryAll(
      `SELECT DISTINCT c.id AS class_id, c.name AS class_name,
               c.grade, s.id AS subject_id, s.name AS subject_name
       FROM classes c
       CROSS JOIN subjects s
       LEFT JOIN class_subjects assignment
         ON assignment.class_id = c.id AND assignment.subject_id = s.id
       WHERE ($1::boolean = FALSE OR assignment.teacher_id = $2 OR c.class_teacher_id = $2)
         AND ($3::int[] IS NULL OR c.grade = ANY($3::int[]))
         AND ${curriculumSubjectExists('s', 'c', '$4')}
       ORDER BY c.grade, c.name, s.name`,
      [isTeacher, req.session.user.id, sectionGrades, getCurrentSchoolYear()]
    );
    res.render('exams/list.njk', {
      title: 'Examinations & Assessments',
      exams,
      classes,
      subjects,
      markTargetGroups: groupMarkTargets(assignedTargets),
      quickTarget: assignedTargets[0] || null,
      flash_success: req.query.success,
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

router.get('/grade/:grade', requireAuth, requireRole('director', 'head_teacher', 'deputy', 'senior_teacher', 'teacher'), async (req, res, next) => {
  try {
    const grade = Number(req.params.grade);
    if (!Number.isInteger(grade) || grade < 0 || grade > 12) {
      return res.status(404).render('error.njk', {
        title: 'Not Found',
        code: 404,
        message: 'The requested grade does not exist.'
      });
    }

    const isTeacher = req.session.user.role === 'teacher';
    const classes = await queryAll(
      `SELECT DISTINCT c.id, c.name, c.grade
       FROM classes c
       LEFT JOIN class_subjects assignment ON assignment.class_id = c.id
       WHERE c.grade = $1
         AND ($2::boolean = FALSE OR (
           (c.class_teacher_id = $3 OR assignment.teacher_id = $3)
           AND ($4::text IS NULL OR c.section = $4)
         ))
       ORDER BY c.name`,
      [grade, isTeacher, req.session.user.id, req.session.user.section || null]
    );
    const classIds = classes.map(item => item.id);
    const exams = classIds.length
      ? await queryAll(
        `SELECT e.*,
                COUNT(DISTINCT mark.id)::int AS mark_count,
                ROUND(AVG(mark.score), 1) AS average_score
         FROM exams e
         LEFT JOIN marks mark
           ON mark.exam_id = e.id AND mark.class_id = ANY($1::uuid[])
         WHERE e.year = $2 OR mark.id IS NOT NULL
         GROUP BY e.id
         ORDER BY e.year DESC, e.term DESC, e.created_at DESC`,
        [classIds, getCurrentSchoolYear()]
      )
      : [];
    const examIds = exams.map(item => item.id);
    const subjectRows = classIds.length && examIds.length
      ? await queryAll(
        `SELECT e.id AS exam_id, s.id AS subject_id, s.name AS subject_name,
                COUNT(DISTINCT learner.id)::int AS learner_count,
                COUNT(DISTINCT mark.learner_id)::int AS marked_count,
                ROUND(AVG(mark.score), 1) AS average_score
         FROM exams e
         JOIN class_subjects assignment ON assignment.class_id = ANY($1::uuid[])
         JOIN classes c ON c.id = assignment.class_id
         JOIN subjects s ON s.id = assignment.subject_id
         LEFT JOIN learners learner
           ON learner.class_id = c.id AND learner.status = 'active'
         LEFT JOIN marks mark
           ON mark.exam_id = e.id AND mark.class_id = c.id AND mark.subject_id = s.id
         WHERE e.id = ANY($2::uuid[])
           AND ${curriculumSubjectExists('s', 'c', 'e.year')}
         GROUP BY e.id, s.id, s.name
         ORDER BY e.id, s.name`,
        [classIds, examIds]
      )
      : [];
    const subjectsByExam = new Map();
    for (const subject of subjectRows) {
      if (!subjectsByExam.has(subject.exam_id)) subjectsByExam.set(subject.exam_id, []);
      subjectsByExam.get(subject.exam_id).push(subject);
    }
    for (const exam of exams) {
      exam.subjects = subjectsByExam.get(exam.id) || [];
    }

    res.render('exams/grade-overview.njk', {
      title: `${gradeLabel(grade)} examination performance`,
      grade,
      gradeName: gradeLabel(grade),
      currentYear: getCurrentSchoolYear(),
      classes,
      exams
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Learner and parent results are scoped to the learner profile linked to the
 * current login. Parent links are resolved through learner_guardians.
 */
router.get('/my-results', requireAuth, requireRole('learner', 'parent'), async (req, res, next) => {
  try {
    const user = req.session.user;
    const learners = user.role === 'learner'
      ? await queryAll(
        `SELECT l.id, l.full_name, l.admission_no, c.name AS class_name
         FROM learners l JOIN classes c ON c.id = l.class_id
         WHERE l.user_id = $1 AND l.status = 'active'`, [user.id])
      : await queryAll(
        `SELECT l.id, l.full_name, l.admission_no, c.name AS class_name
         FROM guardians g
         JOIN learner_guardians lg ON lg.guardian_id = g.id
         JOIN learners l ON l.id = lg.learner_id
         JOIN classes c ON c.id = l.class_id
         WHERE g.user_id = $1 AND l.status = 'active'
         ORDER BY l.full_name`, [user.id]);

    const learnerIds = learners.map(learner => learner.id);
    const reports = learnerIds.length
      ? await queryAll(
        `SELECT DISTINCT e.term, e.year,
                l.id AS learner_id, l.full_name, l.admission_no, c.name AS class_name
         FROM marks m
         JOIN exams e ON e.id = m.exam_id
         JOIN learners l ON l.id = m.learner_id
         JOIN classes c ON c.id = l.class_id
         WHERE m.learner_id = ANY($1::uuid[]) AND l.id IS NOT NULL AND l.status = 'active'
           AND e.assessment_stage = 'end_term'
         ORDER BY e.year DESC, e.term DESC, l.full_name`, [learnerIds])
      : [];

    res.render('exams/my-results.njk', {
      title: user.role === 'parent' ? 'My child’s report cards' : 'My report cards',
      reports
    });
  } catch (err) {
    next(err);
  }
});

// Stable entry points for the nav and dashboard before the user chooses an exam/class.
router.get('/marks', requireAuth, requireRole('teacher', 'senior_teacher', 'deputy', 'developer', 'head_teacher', 'director'), (req, res) => {
  const { exam_id, class_id, subject_id, target } = req.query;
  if (exam_id && typeof target === 'string') {
    const [targetClassId, targetSubjectId] = target.split('|');
    if (targetClassId && targetSubjectId) {
      return res.redirect(`/exams/${encodeURIComponent(exam_id)}/marks/${encodeURIComponent(targetClassId)}/${encodeURIComponent(targetSubjectId)}`);
    }
  }
  if (exam_id && class_id && subject_id) return res.redirect(`/exams/${exam_id}/marks/${class_id}/${subject_id}`);
  return res.redirect('/exams');
});
router.get('/results', requireAuth, requireRole('developer', 'director', 'head_teacher', 'deputy', 'teacher', 'senior_teacher'), (req, res) => res.redirect('/exams'));
router.get('/reports', requireAuth, requireRole('developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'teacher'), (req, res) => res.redirect('/exams'));

router.get('/:examId/overview', requireAuth, requireRole('director', 'head_teacher', 'deputy', 'senior_teacher'), async (req, res, next) => {
  try {
    const exam = await queryOne(`SELECT * FROM exams WHERE id = $1`, [req.params.examId]);
    if (!exam) {
      return res.status(404).render('error.njk', { title: 'Not Found', code: 404, message: 'Exam not found.' });
    }
    const classes = await queryAll(
      `SELECT c.id, c.name, c.grade,
              COUNT(DISTINCT learner.id)::int AS learner_count,
              COUNT(DISTINCT mark.id)::int AS mark_count,
              ROUND(AVG(mark.score), 1) AS average_score
       FROM classes c
       LEFT JOIN learners learner ON learner.class_id = c.id AND learner.status = 'active'
       LEFT JOIN marks mark ON mark.class_id = c.id AND mark.exam_id = $1
       GROUP BY c.id
       ORDER BY c.grade, c.name`,
      [exam.id]
    );
    const assignedSubjects = await queryAll(
      `SELECT c.id AS class_id, c.name AS class_name, s.id AS subject_id, s.name AS subject_name,
              COUNT(DISTINCT learner.id)::int AS learner_count,
              COUNT(DISTINCT mark.learner_id)::int AS marked_count,
              c.grade,
              ROUND(AVG(mark.score), 1) AS average_score
       FROM class_subjects assignment
       JOIN classes c ON c.id = assignment.class_id
       JOIN subjects s ON s.id = assignment.subject_id
       LEFT JOIN learners learner
         ON learner.class_id = c.id AND learner.status = 'active'
       LEFT JOIN marks mark
         ON mark.exam_id = $1 AND mark.class_id = c.id AND mark.subject_id = s.id
       WHERE ${curriculumSubjectExists('s', 'c', '$2')}
       GROUP BY c.id, c.name, c.grade, s.id, s.name
       ORDER BY c.grade, c.name, s.name`,
      [exam.id, exam.year]
    );
    const subjects = assignedSubjects;
    const summary = classes.reduce((totals, item) => {
      totals.learners += Number(item.learner_count);
      totals.markEntries += Number(item.mark_count);
      return totals;
    }, { learners: 0, markEntries: 0 });
    res.render('exams/overview.njk', {
      title: `${exam.name} — Whole-school overview`,
      exam,
      classes,
      subjects,
      summary
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /exams/new
 * Dedicated Create Exam Page (Section 3.3, 10.1)
 */
router.get('/new', requireAuth, requireRole('deputy', 'head_teacher', 'senior_teacher', 'director'), async (req, res, next) => {
  try {
    const currentYear = getCurrentSchoolYear();
    res.render('exams/create.njk', {
      title: 'Create New Examination',
      currentYear,
      errors: [],
      data: { year: currentYear, max_marks: 100 }
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /exams & POST /exams/new
 * Create exam with name, term, year, max_marks.
 * Allowed: deputy, head_teacher, senior_teacher, director
 */
const handleCreateExam = async (req, res, next) => {
  try {
    const { name, term, year, max_marks } = req.body;
    const { stage: assessmentStage, label: assessmentStageLabel } = assessmentStageFromInput(
      req.body.assessment_stage, req.body.assessment_stage_label, name
    );
    const termNum = parseInt(term, 10);
    const yearNum = parseInt(year, 10);
    const maxMarksNum = parseInt(max_marks, 10) || 100;

    const errors = [];
    if (!name || !name.trim()) errors.push('Exam title is required.');
    if (!termNum || termNum < 1 || termNum > 3) errors.push('Term must be 1, 2, or 3.');
    if (!yearNum || yearNum < 2020 || yearNum > 2100) errors.push('Valid academic year is required.');
    if (!maxMarksNum || maxMarksNum < 1 || maxMarksNum > 500) errors.push('Maximum marks must be between 1 and 500.');
    if (assessmentStage === 'custom' && (!assessmentStageLabel || assessmentStageLabel.length > 80)) {
      errors.push('Enter a custom assessment type between 1 and 80 characters.');
    }

    if (errors.length > 0) {
      if (req.headers.accept && req.headers.accept.includes('text/html') && req.path === '/new') {
        return res.render('exams/create.njk', {
          title: 'Create New Examination',
          errors,
          data: req.body,
          currentYear: yearNum || getCurrentSchoolYear()
        });
      }
      return res.redirect('/exams?error=' + encodeURIComponent(errors.join(' ')));
    }

    const result = await queryOne(
      `INSERT INTO exams (name, term, year, assessment_stage, assessment_stage_label, max_marks, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, 'active', $7)
       RETURNING id`,
      [name.trim(), termNum, yearNum, assessmentStage, assessmentStageLabel, maxMarksNum, req.session.user.id]
    );

    await logAudit(req.session.user.id, 'create', 'exams', result.id, null, {
      name: name.trim(),
      term: termNum,
      year: yearNum,
      assessment_stage: assessmentStage,
      assessment_stage_label: assessmentStageLabel,
      max_marks: maxMarksNum
    });

    res.redirect('/exams?success=' + encodeURIComponent(`Exam "${name.trim()}" created successfully.`));
  } catch (err) {
    next(err);
  }
};

router.post('/validate-step', requireAuth, requireRole('deputy', 'head_teacher', 'senior_teacher', 'director'), async (req, res) => {
  const { _wizard_step: step, name, term, year, max_marks: maxMarks, assessment_stage: stage, assessment_stage_label: stageLabel } = req.body;
  if (!['1', '2'].includes(step)) return res.status(400).json({ ok: false, message: 'This exam setup step is invalid.' });
  if (step === '1') {
    if (!name || !name.trim()) return res.status(400).json({ ok: false, message: 'Enter an exam title.' });
    if (![1, 2, 3].includes(Number(term))) return res.status(400).json({ ok: false, message: 'Choose Term 1, 2, or 3.' });
    if (!Number.isInteger(Number(year)) || Number(year) < 2020 || Number(year) > 2100) return res.status(400).json({ ok: false, message: 'Enter an academic year from 2020 to 2100.' });
    if (!['opening', 'mid_term', 'end_term', 'custom'].includes(stage)) return res.status(400).json({ ok: false, message: 'Choose an assessment type.' });
    return wizardStepResponse(req, res, 'exam-setup', 1, 3);
  }
  if (!Number.isInteger(Number(maxMarks)) || Number(maxMarks) < 1 || Number(maxMarks) > 500) return res.status(400).json({ ok: false, message: 'Maximum marks must be between 1 and 500.' });
  if (stage === 'custom' && (!stageLabel || !stageLabel.trim() || stageLabel.trim().length > 80)) return res.status(400).json({ ok: false, message: 'Enter a custom assessment name of 1 to 80 characters.' });
  return wizardStepResponse(req, res, 'exam-setup', 2, 3);
});

router.post('/', requireAuth, requireRole('deputy', 'head_teacher', 'senior_teacher', 'director'), (req, res, next) => {
  const blocked = guardWizardSubmission(req, res, 'exam-setup', 3, 'Complete each exam setup step before activation.');
  if (blocked) return blocked;
  return handleCreateExam(req, res, next);
});
router.post('/new', requireAuth, requireRole('deputy', 'head_teacher', 'senior_teacher', 'director'), (req, res, next) => {
  const blocked = guardWizardSubmission(req, res, 'exam-setup', 3, 'Complete each exam setup step before activation.');
  if (blocked) return blocked;
  return handleCreateExam(req, res, next);
});

const EXAM_MANAGEMENT_ROLES = ['deputy', 'head_teacher', 'senior_teacher', 'director'];

router.get('/:examId/edit', requireAuth, requireRole(...EXAM_MANAGEMENT_ROLES), async (req, res, next) => {
  try {
    const exam = await queryOne(`SELECT * FROM exams WHERE id = $1`, [req.params.examId]);
    if (!exam) {
      return res.status(404).render('error.njk', { title: 'Not Found', code: 404, message: 'Exam not found.' });
    }
    res.render('exams/edit.njk', {
      title: `Edit ${exam.name}`,
      exam,
      data: exam,
      errors: []
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:examId/edit', requireAuth, requireRole(...EXAM_MANAGEMENT_ROLES), async (req, res, next) => {
  try {
    const current = await queryOne(`SELECT * FROM exams WHERE id = $1`, [req.params.examId]);
    if (!current) {
      return res.status(404).render('error.njk', { title: 'Not Found', code: 404, message: 'Exam not found.' });
    }
    const name = String(req.body.name || '').trim();
    const term = Number.parseInt(req.body.term, 10);
    const year = Number.parseInt(req.body.year, 10);
    const maxMarks = Number.parseInt(req.body.max_marks, 10);
    const status = String(req.body.status || '');
    const { stage: assessmentStage, label: assessmentStageLabel } = assessmentStageFromInput(
      req.body.assessment_stage, req.body.assessment_stage_label, name
    );
    const errors = [];
    if (!name) errors.push('Exam title is required.');
    if (!Number.isInteger(term) || term < 1 || term > 3) errors.push('Term must be 1, 2, or 3.');
    if (!Number.isInteger(year) || year < 2020 || year > 2100) errors.push('Valid academic year is required.');
    if (!Number.isInteger(maxMarks) || maxMarks < 1 || maxMarks > 500) errors.push('Maximum marks must be between 1 and 500.');
    if (!['active', 'closed', 'draft'].includes(status)) errors.push('Choose a valid exam status.');
    if (assessmentStage === 'custom' && (!assessmentStageLabel || assessmentStageLabel.length > 80)) {
      errors.push('Enter a custom assessment type between 1 and 80 characters.');
    }

    if (Number.isInteger(maxMarks) && maxMarks >= 1 && maxMarks <= 500) {
      const highest = await queryOne(
        `SELECT MAX(score) AS highest FROM marks WHERE exam_id = $1`,
        [current.id]
      );
      if (highest?.highest !== null && Number(highest.highest) > maxMarks) {
        errors.push(`Maximum marks cannot be lower than the highest score already entered (${highest.highest}).`);
      }
    }

    const data = {
      ...req.body, name, term, year, assessment_stage: assessmentStage,
      assessment_stage_label: assessmentStageLabel, max_marks: maxMarks, status
    };
    if (errors.length) {
      return res.status(400).render('exams/edit.njk', {
        title: `Edit ${current.name}`, exam: current, data, errors
      });
    }

    const updated = await queryOne(
      `UPDATE exams SET name=$2, term=$3, year=$4, assessment_stage=$5,
                        assessment_stage_label=$6, max_marks=$7, status=$8, updated_at=NOW()
       WHERE id=$1 RETURNING *`,
      [current.id, name, term, year, assessmentStage, assessmentStageLabel, maxMarks, status]
    );
    await logAudit(req.session.user.id, 'update', 'exams', current.id, current, updated);
    res.redirect(`/exams?success=${encodeURIComponent(`Exam "${name}" updated successfully.`)}`);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /exams/:id/rubrics
 * Create global rubrics for an exam. Deputy, Developer, Head Teacher.
 */
router.post('/:id/rubrics', requireAuth, requireRole('deputy', 'developer'), async (req, res, next) => {
  try {
    const examId = req.params.id;
    const { name, description, criteria } = req.body;

    if (!name || !name.trim()) {
      return res.redirect('/exams?error=' + encodeURIComponent('Rubric name is required.'));
    }

    let parsedCriteria = null;
    if (criteria) {
      try {
        parsedCriteria = typeof criteria === 'string' ? JSON.parse(criteria) : criteria;
      } catch (e) {
        parsedCriteria = { text: criteria };
      }
    }

    await query(
      `INSERT INTO rubrics (exam_id, name, description, criteria)
       VALUES ($1, $2, $3, $4)`,
      [examId, name.trim(), description ? description.trim() : null, parsedCriteria ? JSON.stringify(parsedCriteria) : null]
    );

    await logAudit(req.session.user.id, 'create_rubric', 'rubrics', examId, null, { name: name.trim() });

    res.redirect('/exams?success=' + encodeURIComponent(`Rubric "${name.trim()}" saved.`));
  } catch (err) {
    next(err);
  }
});

/**
 * GET /exams/template/:classId/:subjectId
 * Download Excel template with learners pre-populated
 */
router.get('/template/:classId/:subjectId', requireAuth, requireRole('developer', 'director', 'head_teacher', 'deputy', 'teacher', 'senior_teacher'), async (req, res, next) => {
  try {
    const { classId, subjectId } = req.params;
    const targetClass = await queryOne(`SELECT * FROM classes WHERE id = $1`, [classId]);
    const targetSubject = await queryOne(`SELECT * FROM subjects WHERE id = $1`, [subjectId]);

    if (!targetClass || !targetSubject) {
      return res.status(404).send('Class or Subject not found.');
    }
    if (req.session.user.role === 'teacher' && !await canTeach(req.session.user, classId, subjectId)) {
      return res.status(403).send('You can download templates only for your assigned class and subject.');
    }

    const learners = await queryAll(
      `SELECT admission_no, full_name
       FROM learners
       WHERE class_id = $1 AND status = 'active'
       ORDER BY admission_no ASC`,
      [classId]
    );

    const buffer = await generateMarksTemplate(classId, subjectId, learners);
    const safeClassName = targetClass.name.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeSubjectName = targetSubject.name.replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename = `Marks_Template_${safeClassName}_${safeSubjectName}.xlsx`;

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /exams/:examId/marks/:classId/:subjectId
 * Marks entry page (list learners, score input).
 * Allowed: teacher, deputy, developer, head_teacher
 */
/** Classes and subjects a teacher may choose from when entering marks. */
async function markSelection(req, classId, year = getCurrentSchoolYear()) {
  const user = req.session.user;
  const isTeacher = user.role === 'teacher';
  const sectionGrades = sectionGradesForUser(user);
  const classes = isTeacher
    ? await queryAll(
        `SELECT DISTINCT c.* FROM classes c
         LEFT JOIN class_subjects cs ON cs.class_id = c.id
         WHERE (c.class_teacher_id = $1 OR cs.teacher_id = $1)
           AND ($2::int[] IS NULL OR c.grade = ANY($2::int[]))
         ORDER BY c.grade ASC, c.name ASC`, [user.id, sectionGrades])
    : sectionGrades
      ? await queryAll(`SELECT * FROM classes WHERE grade = ANY($1::int[]) ORDER BY grade, name`, [sectionGrades])
      : await queryAll(`SELECT * FROM classes ORDER BY grade ASC, name ASC`);
  const targets = classes.length ? await queryAll(
    `SELECT DISTINCT c.id AS class_id, c.name AS class_name,
            c.grade, s.id AS subject_id, s.name AS subject_name
     FROM classes c
     CROSS JOIN subjects s
     LEFT JOIN class_subjects cs ON cs.class_id = c.id AND cs.subject_id = s.id
     WHERE c.id = ANY($1::uuid[])
       AND ($2::boolean = FALSE OR cs.teacher_id = $3 OR c.class_teacher_id = $3)
       AND ${curriculumSubjectExists('s', 'c', '$4')}
     ORDER BY c.name, s.name`,
    [classes.map(item => item.id), isTeacher, user.id, year]
  ) : [];
  const classSubjects = targets
    .filter(item => item.class_id === classId)
    .map(item => ({ id: item.subject_id, name: item.subject_name }));
  return { classes, subjects: classSubjects, markTargets: targets };
}

router.get('/:examId/marks/:classId/:subjectId', requireAuth, requireRole('teacher', 'senior_teacher', 'deputy', 'developer', 'head_teacher', 'director'), async (req, res, next) => {
  try {
    const { examId, classId, subjectId } = req.params;

    const exam = await queryOne(`SELECT * FROM exams WHERE id = $1`, [examId]);
    const targetClass = await queryOne(`SELECT * FROM classes WHERE id = $1`, [classId]);
    const targetSubject = await queryOne(`SELECT * FROM subjects WHERE id = $1`, [subjectId]);

    if (!exam || !targetClass || !targetSubject) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Exam, Class, or Subject not found.' });
    }
    if (!await classHasSubject(classId, subjectId, exam.year)) {
      return res.status(403).render('error.njk', {
        title: 'Subject Not Assigned',
        message: 'This subject is not assigned to the selected class.',
        code: 403
      });
    }
    if (!isWithinTeacherSection(req.session.user, targetClass.grade)) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'This class is outside your school section.', code: 403 });
    }
    if (req.session.user.role === 'teacher' && (exam.status !== 'active' || !await canTeach(req.session.user, classId, subjectId))) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can enter marks only for active exams and your assigned class and subject.', code: 403 });
    }

    // Get active learners in class
    const learners = await queryAll(
      `SELECT id, admission_no, full_name
       FROM learners
       WHERE class_id = $1 AND status = 'active'
       ORDER BY admission_no ASC`,
      [classId]
    );

    // Get existing marks
    const marks = await queryAll(
      `SELECT * FROM marks
       WHERE exam_id = $1 AND class_id = $2 AND subject_id = $3`,
      [examId, classId, subjectId]
    );

    const marksMap = {};
    marks.forEach(m => {
      const grading = calculateGrade(m.score, exam.max_marks);
      marksMap[m.learner_id] = {
        ...m,
        auto_comment: commentForGrade(grading.grade)
      };
    });

    const scores = marks
      .filter(mark => mark.score !== null && mark.score !== undefined)
      .map(mark => Number(mark.score));
    const performance = {
      learnerCount: learners.length,
      markedCount: scores.length,
      unmarkedCount: Math.max(0, learners.length - scores.length),
      average: scores.length ? Math.round((scores.reduce((total, score) => total + score, 0) / scores.length) * 10) / 10 : null,
      highest: scores.length ? Math.max(...scores) : null,
      lowest: scores.length ? Math.min(...scores) : null
    };

    const rubrics = await queryAll(`SELECT * FROM rubrics WHERE exam_id = $1`, [examId]);

    res.render('exams/marks.njk', {
      title: `Enter Marks: ${exam.name} - ${targetClass.name} (${targetSubject.name})`,
      exam,
      targetClass,
      targetSubject,
      learners,
      marksMap,
      rubrics,
      performance,
      canManageExam: EXAM_MANAGEMENT_ROLES.includes(req.session.user.role),
      ...await markSelection(req, targetClass.id, exam.year),
      flash_success: req.query.success,
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /exams/:examId/marks
 * Save marks (validate within max_marks). Teacher, Deputy, Developer, Head Teacher.
 */
router.post('/:examId/marks', requireAuth, requireRole('teacher', 'senior_teacher', 'deputy', 'developer', 'head_teacher', 'director'), async (req, res, next) => {
  try {
    const examId = req.params.examId;
    const { class_id, subject_id } = req.body;

    const exam = await queryOne(`SELECT * FROM exams WHERE id = $1`, [examId]);
    if (!exam) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Exam not found.' });
    }
    const targetClass = await queryOne('SELECT grade FROM classes WHERE id = $1', [class_id]);
    const targetSubject = await queryOne('SELECT name FROM subjects WHERE id = $1', [subject_id]);
    if (!targetClass || !targetSubject) {
      return res.status(400).render('error.njk', {
        title: 'Class and Subject Required',
        message: 'Select a valid class and subject before saving marks.',
        code: 400
      });
    }
    if (!await classHasSubject(class_id, subject_id, exam.year)) {
      return res.status(403).render('error.njk', {
        title: 'Subject Not Assigned',
        message: 'Marks can only be saved for subjects assigned to the selected class.',
        code: 403
      });
    }
    if (!isWithinTeacherSection(req.session.user, targetClass.grade)) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'This class is outside your school section.', code: 403 });
    }
    if (req.session.user.role === 'teacher' && (exam.status !== 'active' || !await canTeach(req.session.user, class_id, req.body.subject_id))) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can save marks only for active exams and your assigned class and subject.', code: 403 });
    }

    const marksEntries = [];
    const marksToClear = [];
    const errors = [];

    // Parse inputs formatted as score_{learnerId} and remarks_{learnerId}
    for (const [key, val] of Object.entries(req.body)) {
      if (key.startsWith('score_')) {
        const learnerId = key.replace('score_', '');
        if (val === '' || val === null || val === undefined) {
          marksToClear.push(learnerId);
          continue;
        }
        const rawScore = Number(val);
        const remarks = (req.body[`remarks_${learnerId}`] || '').trim();

        if (isNaN(rawScore) || rawScore < 0 || rawScore > exam.max_marks) {
          errors.push(`Invalid score "${val}" for learner ID ${learnerId}. Must be between 0 and ${exam.max_marks}.`);
        } else {
          const grading = calculateGrade(rawScore, exam.max_marks);
          marksEntries.push({
            learnerId,
            score: rawScore,
            grade: grading.grade,
            remarks
          });
        }
      }
    }

    const affectedLearnerIds = [...new Set([...marksEntries, ...marksToClear].map(entry =>
      typeof entry === 'string' ? entry : entry.learnerId
    ))];
    if (!errors.length && affectedLearnerIds.length) {
      const validLearners = await queryAll(
        `SELECT id FROM learners WHERE id = ANY($1::uuid[]) AND class_id = $2 AND status = 'active'`,
        [affectedLearnerIds, class_id]
      );
      if (validLearners.length !== affectedLearnerIds.length) errors.push('One or more learners are not active members of the selected class.');
    }

    if (errors.length > 0) {
      return res.redirect(`/exams/${examId}/marks/${class_id}/${subject_id}?error=` + encodeURIComponent(errors.join(' ')));
    }

    let clearedMarksCount = 0;
    if (marksEntries.length > 0 || marksToClear.length > 0) {
      await transaction(async (client) => {
        if (marksToClear.length) {
          const deleted = await client.query(
            `DELETE FROM marks
             WHERE exam_id=$1 AND class_id=$2 AND subject_id=$3 AND learner_id=ANY($4::uuid[])
             RETURNING id`,
            [examId, class_id, subject_id, marksToClear]
          );
          clearedMarksCount = deleted.rowCount;
        }
        for (const entry of marksEntries) {
          await client.query(
            `INSERT INTO marks (exam_id, learner_id, subject_id, class_id, score, grade, remarks, entered_by, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
             ON CONFLICT (exam_id, learner_id, subject_id)
             DO UPDATE SET score = EXCLUDED.score, grade = EXCLUDED.grade, remarks = EXCLUDED.remarks,
                           entered_by = EXCLUDED.entered_by, updated_at = NOW()`,
            [examId, entry.learnerId, subject_id, class_id, entry.score, entry.grade, entry.remarks, req.session.user.id]
          );
        }
      });

      await logAudit(req.session.user.id, 'save_marks', 'marks', examId, null, {
        class_id,
        subject_id,
        count: marksEntries.length,
        cleared: clearedMarksCount
      });
    }

    const message = `Saved ${marksEntries.length} marks entries${clearedMarksCount ? ` and cleared ${clearedMarksCount}` : ''}.`;
    res.redirect(`/exams/${examId}/marks/${class_id}/${subject_id}?success=` + encodeURIComponent(message));
  } catch (err) {
    next(err);
  }
});

/**
 * GET /exams/:examId/import
 * Excel import page. Show template link and selector.
 */
router.get('/:examId/import', requireAuth, requireRole('teacher', 'senior_teacher', 'deputy', 'developer', 'head_teacher'), async (req, res, next) => {
  try {
    const examId = req.params.examId;
    const exam = await queryOne(`SELECT * FROM exams WHERE id = $1`, [examId]);
    if (!exam) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Exam not found.' });
    }
    if (req.session.user.role === 'teacher' && exam.status !== 'active') {
      return res.status(403).render('error.njk', { title: 'Assessment Closed', message: 'Teachers can import marks only into active exams.', code: 403 });
    }

    const { classes, markTargets } = await markSelection(req, null, exam.year);
    const selectedClassId = req.query.class_id || (classes[0] ? classes[0].id : null);
    const selectedTargets = markTargets.filter(target => target.class_id === selectedClassId);
    const selectedTarget = selectedTargets.find(target => target.subject_id === req.query.subject_id) || selectedTargets[0];
    const selectedSubjectId = selectedTarget ? selectedTarget.subject_id : null;
    const selectedTargetValue = selectedTarget ? `${selectedTarget.class_id}|${selectedTarget.subject_id}` : '';

    res.render('exams/import.njk', {
      title: `Import Marks via Excel: ${exam.name}`,
      exam,
      classes,
      markTargets,
      selectedClassId,
      selectedSubjectId,
      selectedTargetValue,
      preview: null,
      flash_success: req.query.success,
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /exams/:examId/import
 * Upload Excel/CSV, preview with validation.
 */
router.post('/:examId/import', requireAuth, requireRole('teacher', 'senior_teacher', 'deputy', 'developer', 'head_teacher'), upload.single('excel_file'), async (req, res, next) => {
  try {
    const examId = req.params.examId;
    const { class_id, subject_id } = req.body;

    const exam = await queryOne(`SELECT * FROM exams WHERE id = $1`, [examId]);
    const targetClass = await queryOne(`SELECT * FROM classes WHERE id = $1`, [class_id]);
    const targetSubject = await queryOne(`SELECT * FROM subjects WHERE id = $1`, [subject_id]);

    if (!exam || !targetClass || !targetSubject) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Exam, Class or Subject not found.', code: 404 });
    }
    if (req.session.user.role === 'teacher' && (exam.status !== 'active' || !await canTeach(req.session.user, class_id, req.body.subject_id))) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'Imports require an active exam and an assigned class and subject.', code: 403 });
    }
    if (!isWithinTeacherSection(req.session.user, targetClass.grade) || !await classHasSubject(class_id, subject_id, exam.year)) {
      return res.status(403).render('error.njk', {
        title: 'Invalid Import', code: 403,
        message: 'Choose a learning area from the selected class curriculum and your school section.'
      });
    }

    if (!req.file || !req.file.buffer) {
      return res.redirect(`/exams/${examId}/import?class_id=${class_id}&subject_id=${subject_id}&error=` + encodeURIComponent('Please choose an Excel file to upload.'));
    }

    const learners = await queryAll(
      `SELECT id, admission_no, full_name
       FROM learners
       WHERE class_id = $1 AND status = 'active'`,
      [class_id]
    );

    let parsedResult;
    try {
      parsedResult = await parseMarksExcel(req.file.buffer, learners, exam.max_marks, path.extname(req.file.originalname));
    } catch (parseError) {
      return res.redirect(`/exams/${examId}/import?class_id=${class_id}&subject_id=${subject_id}&error=` + encodeURIComponent(`Excel parse failed: ${parseError.message}`));
    }

    // Save job into import_jobs
    const jobResult = await queryOne(
      `INSERT INTO import_jobs (exam_id, class_id, subject_id, file_path, status, uploaded_by, row_count, error_count)
       VALUES ($1, $2, $3, $4, 'previewed', $5, $6, $7)
       RETURNING id`,
      [examId, class_id, subject_id, req.file.originalname, req.session.user.id, parsedResult.rows.length, parsedResult.errorCount]
    );

    // Save rows into import_rows
    await transaction(async (client) => {
      for (const row of parsedResult.rows) {
        await client.query(
          `INSERT INTO import_rows (job_id, row_number, admission_no, learner_name, score, valid, errors, learner_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            jobResult.id,
            row.row_number,
            row.admission_no,
            row.learner_name,
            row.score,
            row.valid,
            row.errors && row.errors.length ? JSON.stringify(row.errors) : null,
            row.learner_id
          ]
        );
      }
    });

    const { classes, markTargets } = await markSelection(req, null, exam.year);

    res.render('exams/import.njk', {
      title: `Preview Excel Import: ${exam.name}`,
      exam,
      targetClass,
      targetSubject,
      classes,
      markTargets,
      selectedClassId: class_id,
      selectedSubjectId: subject_id,
      preview: {
        jobId: jobResult.id,
        rows: parsedResult.rows,
        validCount: parsedResult.validCount,
        errorCount: parsedResult.errorCount,
        validAdmissionNosJson: JSON.stringify(learners.map(learner => String(learner.admission_no).toLowerCase()))
          .replace(/</g, '\\u003c')
      }
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /exams/:examId/import/:jobId/confirm
 * Save confirmed import rows. No duplicates.
 */
router.post('/:examId/import/:jobId/confirm', requireAuth, requireRole('teacher', 'senior_teacher', 'deputy', 'developer', 'head_teacher'), async (req, res, next) => {
  try {
    const { examId, jobId } = req.params;

    const job = await queryOne(`SELECT * FROM import_jobs WHERE id = $1 AND exam_id = $2`, [jobId, examId]);
    if (!job) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Import job not found.' });
    }
    if (job.status === 'confirmed') {
      return res.status(409).render('error.njk', { title: 'Import Already Confirmed', message: 'This import has already been saved.' });
    }
    if (req.session.user.role === 'teacher' && (job.uploaded_by !== req.session.user.id ||
        !await canAccessClass(req.session.user.id, job.class_id))) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can confirm only your own import for an assigned class and subject.', code: 403 });
    }

    const exam = await queryOne(`SELECT * FROM exams WHERE id = $1`, [examId]);
    if (!exam) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Exam not found.' });
    }
    if (req.session.user.role === 'teacher' && exam.status !== 'active') {
      return res.status(403).render('error.njk', { title: 'Assessment Closed', message: 'Teachers can import marks only into active exams.', code: 403 });
    }
    const jobClass = await queryOne('SELECT grade FROM classes WHERE id = $1', [job.class_id]);
    if (!jobClass || !isWithinTeacherSection(req.session.user, jobClass.grade)
        || !await classHasSubject(job.class_id, job.subject_id, exam.year)
        || (req.session.user.role === 'teacher' && !await canTeach(req.session.user, job.class_id, job.subject_id))) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied', code: 403,
        message: 'This import is outside your class, section, or current curriculum assignments.'
      });
    }

    const storedRows = await queryAll(
      `SELECT * FROM import_rows WHERE job_id = $1 ORDER BY row_number`,
      [jobId]
    );
    const learners = await queryAll(
      `SELECT id, admission_no, full_name
       FROM learners WHERE class_id = $1 AND status = 'active'
       ORDER BY admission_no`,
      [job.class_id]
    );
    const seenAdmissions = new Set();
    const rows = storedRows.map(stored => {
      const admissionKey = `admission_no_${stored.row_number}`;
      const scoreKey = `score_${stored.row_number}`;
      const admissionNo = Object.prototype.hasOwnProperty.call(req.body, admissionKey)
        ? req.body[admissionKey]
        : stored.admission_no;
      const score = Object.prototype.hasOwnProperty.call(req.body, scoreKey)
        ? req.body[scoreKey]
        : stored.score;
      return {
        row_number: stored.row_number,
        ...validateImportRow({
          'Admission No': admissionNo,
          'Learner Name': stored.learner_name,
          Score: score
        }, learners, exam.max_marks, seenAdmissions)
      };
    });
    const validRows = rows.filter(row => row.valid && row.learner_id && row.score !== null);
    const errorCount = rows.length - validRows.length;

    if (rows.length === 0) {
      return res.redirect(`/exams/${examId}/import?error=` + encodeURIComponent('No valid rows found to confirm.'));
    }

    if (errorCount) {
      const targetClass = await queryOne(`SELECT * FROM classes WHERE id = $1`, [job.class_id]);
      const targetSubject = await queryOne(`SELECT * FROM subjects WHERE id = $1`, [job.subject_id]);
      return res.status(422).render('exams/import.njk', {
        title: `Edit Excel Import: ${exam.name}`,
        exam,
        targetClass,
        targetSubject,
        selectedClassId: job.class_id,
        selectedSubjectId: job.subject_id,
        preview: {
          jobId,
          rows,
          validCount: validRows.length,
          errorCount,
          validAdmissionNosJson: JSON.stringify(learners.map(learner => String(learner.admission_no).toLowerCase()))
            .replace(/</g, '\\u003c')
        },
        flash_error: 'Correct the highlighted rows before saving. No marks have been changed.'
      });
    }

    await transaction(async (client) => {
      for (const row of validRows) {
        const grading = calculateGrade(row.score, exam.max_marks);
        await client.query(
          `INSERT INTO marks (exam_id, learner_id, subject_id, class_id, score, grade, remarks, entered_by, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
           ON CONFLICT (exam_id, learner_id, subject_id)
           DO UPDATE SET score = EXCLUDED.score, grade = EXCLUDED.grade,
                         entered_by = EXCLUDED.entered_by, updated_at = NOW()`,
          [examId, row.learner_id, job.subject_id, job.class_id, row.score, grading.grade, 'Excel imported', req.session.user.id]
        );
        await client.query(
          `UPDATE import_rows
           SET admission_no=$3, learner_name=$4, score=$5, valid=TRUE, errors=NULL, learner_id=$6
           WHERE job_id=$1 AND row_number=$2`,
          [jobId, row.row_number, row.admission_no, row.learner_name, row.score, row.learner_id]
        );
      }

      await client.query(
        `UPDATE import_jobs SET status = 'confirmed', error_count = 0, updated_at = NOW() WHERE id = $1`,
        [jobId]
      );
    });

    await logAudit(req.session.user.id, 'confirm_import', 'import_jobs', jobId, null, {
      exam_id: examId,
      class_id: job.class_id,
      subject_id: job.subject_id,
      saved_rows: validRows.length,
      edited_rows: validRows.filter(row => {
        const stored = storedRows.find(item => item.row_number === row.row_number);
        return stored && (String(stored.admission_no || '') !== row.admission_no
          || Number(stored.score) !== Number(row.score));
      }).length
    });

    res.redirect(`/exams/${examId}/marks/${job.class_id}/${job.subject_id}?success=` + encodeURIComponent(`Successfully imported ${validRows.length} marks.`));
  } catch (err) {
    next(err);
  }
});

/**
 * GET /exams/:examId/results/:classId
 * Results sheet (printable). Matrix of learners and subjects with rankings and statistics.
 */
router.get('/:examId/results/:classId', requireAuth, requireRole('developer', 'director', 'head_teacher', 'deputy', 'teacher', 'senior_teacher', 'secretary'), async (req, res, next) => {
  try {
    const { examId, classId } = req.params;

    if (!['developer', 'director', 'head_teacher', 'deputy', 'teacher', 'senior_teacher'].includes(req.session.user.role)) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You cannot view class results.', code: 403 });
    }
    if (['teacher', 'senior_teacher'].includes(req.session.user.role)) {
      const allowed = await canAccessClass(req.session.user.id, classId);
      const requestedClass = await queryOne(`SELECT grade FROM classes WHERE id=$1`, [classId]);
      if (!allowed || !requestedClass || !isWithinTeacherSection(req.session.user, requestedClass.grade)) {
        return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can only view results for your assigned classes.', code: 403 });
      }
    }

    const exam = await queryOne(`SELECT * FROM exams WHERE id = $1`, [examId]);
    const targetClass = await queryOne(
      `SELECT c.*, p.full_name as class_teacher_name
       FROM classes c
       LEFT JOIN profiles p ON c.class_teacher_id = p.id
       WHERE c.id = $1`,
      [classId]
    );

    if (!exam || !targetClass) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Exam or Class not found.' });
    }

    // Get subjects for this class
    const assignedSubjects = await queryAll(
      `SELECT DISTINCT ON (LOWER(BTRIM(subject.name))) subject.id, subject.name, subject.code
       FROM curriculum_schemes curriculum
       JOIN subjects subject ON LOWER(BTRIM(subject.name)) = LOWER(BTRIM(curriculum.subject))
       WHERE curriculum.grade = $1
         AND curriculum.status IN ('active', 'pending_approval')
         AND curriculum.year = (
           SELECT MAX(available.year) FROM curriculum_schemes available
           WHERE available.grade = $1 AND available.year <= $2
             AND available.status IN ('active', 'pending_approval')
         )
       ORDER BY LOWER(BTRIM(subject.name)), (curriculum.status = 'active') DESC, subject.name`,
      [targetClass.grade, exam.year]
    );
    const subjects = assignedSubjects;

    // Get active learners in class
    const learners = await queryAll(
      `SELECT id, admission_no, full_name, gender
       FROM learners
       WHERE class_id = $1 AND status = 'active'
       ORDER BY admission_no ASC`,
      [classId]
    );

    // Get all marks for this exam and class
    const marks = await queryAll(
      `SELECT * FROM marks WHERE exam_id = $1 AND class_id = $2 AND subject_id = ANY($3::uuid[])`,
      [examId, classId, subjects.map(subject => subject.id)]
    );

    // Build lookup table: learnerId -> { subjectId: score }
    const marksGrid = {};
    learners.forEach(l => {
      marksGrid[l.id] = {};
    });

    marks.forEach(m => {
      if (marksGrid[m.learner_id]) {
        marksGrid[m.learner_id][m.subject_id] = Number(m.score);
      }
    });

    // Compute totals, averages, and ranks
    const learnerResults = learners.map(l => {
      const scores = marksGrid[l.id];
      let total = 0;
      let count = 0;
      subjects.forEach(s => {
        if (scores[s.id] !== undefined) {
          total += scores[s.id];
          count++;
        }
      });
      const avg = count > 0 ? (total / count) : 0;
      const subjectGrades = {};
      subjects.forEach(s => {
        if (scores[s.id] !== undefined) {
          subjectGrades[s.id] = calculateGrade(scores[s.id], exam.max_marks).grade;
        }
      });
      return {
        ...l,
        scores,
        subjectGrades,
        total,
        count,
        average: Math.round(avg * 10) / 10,
        grade: count ? calculateGrade(avg, exam.max_marks).grade : '-'
      };
    });

    // Sort by total descending to determine rank
    learnerResults.sort((a, b) => b.total - a.total);
    learnerResults.forEach((lr, idx) => {
      lr.rank = idx + 1;
    });

    // Compute subject statistics
    const subjectStats = {};
    subjects.forEach(s => {
      const subjectScores = learnerResults
        .map(lr => lr.scores[s.id])
        .filter(sc => sc !== undefined);

      if (subjectScores.length > 0) {
        const sum = subjectScores.reduce((a, b) => a + b, 0);
        subjectStats[s.id] = {
          average: Math.round((sum / subjectScores.length) * 10) / 10,
          highest: Math.max(...subjectScores),
          lowest: Math.min(...subjectScores),
          count: subjectScores.length
        };
      } else {
        subjectStats[s.id] = { average: 0, highest: 0, lowest: 0, count: 0 };
      }
    });

    // Class overall average
    const totalAvgs = learnerResults.filter(lr => lr.count > 0).map(lr => lr.average);
    const classMean = totalAvgs.length > 0
      ? Math.round((totalAvgs.reduce((a, b) => a + b, 0) / totalAvgs.length) * 10) / 10
      : 0;

    res.render('exams/results.njk', {
      title: `Results Sheet: ${exam.name} - ${targetClass.name}`,
      exam,
      targetClass,
      subjects,
      learnerResults,
      subjectStats,
      classMean,
      totalLearners: learners.length
    });
  } catch (err) {
    next(err);
  }
});

const REPORT_STAGES = [
  { key: 'opening', label: 'Opening exams' },
  { key: 'mid_term', label: 'Midterm exams' },
  { key: 'end_term', label: 'End term exams' }
];

async function loadTermReport(req, yearValue, termValue, learnerId) {
  const year = Number.parseInt(yearValue, 10);
  const term = Number.parseInt(termValue, 10);
  if (!Number.isInteger(year) || year < 2020 || year > 2100 || ![1, 2, 3].includes(term)) return null;
  const role = req.session.user.role;
  const allowedRoles = ['director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary', 'teacher', 'learner', 'parent'];
  if (!allowedRoles.includes(role)) return { forbidden: 'You cannot view learner report cards.' };

  if (role === 'learner') {
    const ownsLearner = await queryOne('SELECT 1 FROM learners WHERE id = $1 AND user_id = $2', [learnerId, req.session.user.id]);
    if (!ownsLearner) return { forbidden: 'Learners can only view their own report card.' };
  } else if (role === 'parent') {
    const linked = await queryOne(
      `SELECT 1 FROM guardians g JOIN learner_guardians lg ON lg.guardian_id = g.id
       WHERE g.user_id = $1 AND lg.learner_id = $2 LIMIT 1`, [req.session.user.id, learnerId]);
    if (!linked) return { forbidden: 'You can only view report cards for linked learners.' };
  }

  const learner = await queryOne(
    `SELECT l.id, l.full_name, l.admission_no, c.id AS class_id, c.name AS class_name,
            c.grade AS class_grade, p.full_name AS class_teacher_name
     FROM learners l JOIN classes c ON c.id = l.class_id
     LEFT JOIN profiles p ON p.id = c.class_teacher_id
     WHERE l.id = $1 AND l.status = 'active'`, [learnerId]);
  if (!learner) return null;
  if (['teacher', 'senior_teacher'].includes(role)) {
    if (!isWithinTeacherSection(req.session.user, learner.class_grade)
        || (role === 'teacher' && !await canAccessClass(req.session.user.id, learner.class_id))) {
      return { forbidden: 'You can only view report cards for classes in your assigned school section.' };
    }
  }

  const exams = await queryAll(
    `SELECT id, assessment_stage, status, max_marks, updated_at, created_at
     FROM exams WHERE term = $1 AND year = $2 AND status <> 'draft'
     ORDER BY (status = 'closed') DESC, updated_at DESC, created_at DESC`, [term, year]);
  const stageExams = {};
  for (const exam of exams) {
    if (REPORT_STAGES.some(stage => stage.key === exam.assessment_stage) && !stageExams[exam.assessment_stage]) {
      stageExams[exam.assessment_stage] = exam;
    }
  }

  const subjects = await queryAll(
    `SELECT DISTINCT ON (LOWER(BTRIM(subject.name))) subject.id, subject.name, subject.code
     FROM curriculum_schemes curriculum
     JOIN subjects subject ON LOWER(BTRIM(subject.name)) = LOWER(BTRIM(curriculum.subject))
     WHERE curriculum.grade = $1
       AND curriculum.status IN ('active', 'pending_approval')
       AND curriculum.year = (
         SELECT MAX(available.year) FROM curriculum_schemes available
         WHERE available.grade = $1 AND available.year <= $2
           AND available.status IN ('active', 'pending_approval')
       )
     ORDER BY LOWER(BTRIM(subject.name)), (curriculum.status = 'active') DESC, subject.name`,
    [learner.class_grade, year]);

  const examIds = REPORT_STAGES.map(stage => stageExams[stage.key]?.id).filter(Boolean);
  const marks = examIds.length && subjects.length
    ? await queryAll(
      `SELECT mark.exam_id, mark.subject_id, mark.score, mark.grade,
              exam.assessment_stage, exam.max_marks
       FROM marks mark JOIN exams exam ON exam.id = mark.exam_id
       WHERE mark.learner_id = $1 AND mark.class_id = $2
         AND mark.exam_id = ANY($3::uuid[]) AND mark.subject_id = ANY($4::uuid[])`,
      [learnerId, learner.class_id, examIds, subjects.map(subject => subject.id)])
    : [];

  const stageValues = Object.fromEntries(REPORT_STAGES.map(stage => [stage.key, []]));
  const subjectRows = subjects.map(subject => ({ ...subject, results: {}, average: null, grade: '-' }));
  const subjectById = new Map(subjectRows.map(subject => [subject.id, subject]));
  const subjectAverages = [];
  for (const mark of marks) {
    const subject = subjectById.get(mark.subject_id);
    if (!subject) continue;
    const score = Number(mark.score);
    const maxMarks = Number(mark.max_marks) || 100;
    const percentage = Math.round((score / maxMarks) * 1000) / 10;
    const grade = calculateGrade(score, maxMarks).grade;
    subject.results[mark.assessment_stage] = { score, max_marks: maxMarks, percentage, grade };
    stageValues[mark.assessment_stage].push(percentage);
  }
  for (const subject of subjectRows) {
    const values = Object.values(subject.results).map(result => result.percentage);
    if (values.length) {
      subject.average = Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 10) / 10;
      subject.grade = calculateGrade(subject.average, 100).grade;
      subjectAverages.push(subject.average);
    }
  }

  const stageSummaries = {};
  for (const stage of REPORT_STAGES) {
    const values = stageValues[stage.key];
    const average = values.length
      ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 10) / 10
      : null;
    stageSummaries[stage.key] = {
      available: Boolean(stageExams[stage.key]),
      marked: values.length,
      average,
      grade: average === null ? '—' : calculateGrade(average, 100).grade
    };
  }
  const overallAverage = subjectAverages.length
    ? Math.round(subjectAverages.reduce((sum, value) => sum + value, 0) / subjectAverages.length * 10) / 10
    : null;
  const overallGrade = overallAverage === null ? '—' : calculateGrade(overallAverage, 100).grade;

  const attendanceRow = await queryOne(
    `SELECT COUNT(*) FILTER (WHERE record.status = 'present')::int AS present,
            COUNT(*)::int AS recorded
     FROM attendance_records record
     JOIN attendance_registers register ON register.id = record.register_id
     JOIN school_academic_terms school_term
       ON school_term.school_year = $2 AND school_term.term = $3
      AND register.date BETWEEN school_term.starts_on AND school_term.ends_on
     WHERE record.learner_id = $1 AND register.class_id = $4`,
    [learnerId, year, term, learner.class_id]);

  return {
    year, term, learner, stages: REPORT_STAGES, stageExams, stageSummaries,
    subjects: subjectRows, overallAverage, overallGrade,
    overallComment: overallAverage === null
      ? 'Assessment results have not yet been entered for this term.'
      : commentForGrade(overallGrade),
    attendance: { present: Number(attendanceRow?.present || 0), recorded: Number(attendanceRow?.recorded || 0) }
  };
}

function reportLoadError(res, report) {
  if (report?.forbidden) return res.status(403).render('error.njk', { title: 'Access Denied', code: 403, message: report.forbidden });
  return res.status(404).render('error.njk', { title: 'Report not found', code: 404, message: 'The learner term report could not be found.' });
}

router.get('/term-report/:year/:term/class/:classId.pdf', requireAuth, async (req, res, next) => {
  try {
    if (!REPORT_DOWNLOAD_ROLES.includes(req.session.user.role)) {
      return res.status(403).render('error.njk', {
        title: 'Download Not Allowed', code: 403,
        message: 'Bulk report card downloads are limited to the Director, Head Teacher, Deputy, Senior Teacher and Secretary.'
      });
    }
    const { year, term, classId } = req.params;
    const targetClass = await queryOne('SELECT id, name FROM classes WHERE id = $1', [classId]);
    if (!targetClass) return reportLoadError(res, null);
    const finalAssessment = await queryOne(
      `SELECT 1 FROM exams
       WHERE year = $1 AND term = $2 AND assessment_stage = 'end_term' AND status <> 'draft'
       LIMIT 1`,
      [year, term]);
    if (!finalAssessment) {
      return res.status(409).render('error.njk', {
        title: 'End term results are not ready', code: 409,
        message: 'Class report cards can be downloaded after the end term assessment is set up.'
      });
    }
    const learners = await queryAll(
      `SELECT id FROM learners WHERE class_id = $1 AND status = 'active' ORDER BY admission_no`,
      [classId]);
    if (!learners.length) {
      return res.status(404).render('error.njk', {
        title: 'No Learners', code: 404, message: 'There are no active learners in this class.'
      });
    }
    const reports = [];
    for (let offset = 0; offset < learners.length; offset += 4) {
      const batch = await Promise.all(learners.slice(offset, offset + 4).map(
        learner => loadTermReport(req, year, term, learner.id)
      ));
      const invalidReport = batch.find(report => !report || report.forbidden);
      if (invalidReport) return reportLoadError(res, invalidReport);
      reports.push(...batch);
    }
    const pdf = await generateTermReportPdf(reports);
    const filename = `Mary-Royal-Term-${term}-${year}-${String(targetClass.name).replace(/[^A-Za-z0-9_-]/g, '_')}-Reports.pdf`;
    res.type('application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(pdf);
  } catch (err) {
    next(err);
  }
});

router.get('/term-report/:year/:term/:learnerId.pdf', requireAuth, async (req, res, next) => {
  try {
    if (req.session.user.role === 'teacher') {
      return res.status(403).render('error.njk', {
        title: 'Download Not Allowed', code: 403,
        message: 'Teachers can view report cards, but only the school leadership team and secretary can download them in bulk.'
      });
    }
    const report = await loadTermReport(req, req.params.year, req.params.term, req.params.learnerId);
    if (!report || report.forbidden) return reportLoadError(res, report);
    const pdf = await generateTermReportPdf(report);
    const filename = `Mary-Royal-Term-${report.term}-${report.year}-${String(report.learner.admission_no).replace(/[^A-Za-z0-9_-]/g, '_')}-Report.pdf`;
    res.type('application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(pdf);
  } catch (err) {
    next(err);
  }
});

router.get('/term-report/:year/:term/:learnerId', requireAuth, async (req, res, next) => {
  try {
    const report = await loadTermReport(req, req.params.year, req.params.term, req.params.learnerId);
    if (!report || report.forbidden) return reportLoadError(res, report);
    res.render('exams/report-card.njk', {
      title: `Term ${report.term} Report Card`,
      canDownloadReportCards: REPORT_DOWNLOAD_ROLES.includes(req.session.user.role),
      ...report
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:examId/report-card/:learnerId', requireAuth, async (req, res, next) => {
  try {
    const exam = await queryOne(`SELECT year, term FROM exams WHERE id = $1`, [req.params.examId]);
    if (!exam) return res.status(404).render('error.njk', { title: 'Not Found', code: 404, message: 'Assessment not found.' });
    return res.redirect(`/exams/term-report/${exam.year}/${exam.term}/${req.params.learnerId}`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
