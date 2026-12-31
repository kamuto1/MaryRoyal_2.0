const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll } = require('../db/connection');
const { requireAuth, requireRole, logAudit, canAccessClass } = require('../middleware/auth');
const { visibleClassesFor, sectionLabel } = require('../lib/school-sections');

const ALL_STAFF_ROLES = ['director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary', 'accountant', 'teacher'];
const MANAGE_ROLES = ['director', 'head_teacher', 'developer', 'secretary'];

// ---------------------------------------------------------------------------
// GET /classes - List all classes with teacher assignments
// ---------------------------------------------------------------------------
router.get('/', requireAuth, requireRole(...ALL_STAFF_ROLES), async (req, res, next) => {
  try {
    const user = req.session.user;
    const allClasses = await queryAll(
      `SELECT c.id, c.name, c.grade, c.stream, c.section, c.created_at,
              ct.id AS class_teacher_id, ct.full_name AS class_teacher_name,
              COUNT(DISTINCT l.id) AS learner_count,
              COUNT(DISTINCT cs.id) AS subject_count,
              CASE
                WHEN c.grade = 0 THEN 5
                WHEN c.grade BETWEEN 1 AND 3 THEN 7
                WHEN c.grade BETWEEN 4 AND 6 THEN 8
                WHEN c.grade BETWEEN 7 AND 9 THEN 9
                ELSE 7
              END AS curriculum_area_limit
       FROM classes c
       LEFT JOIN profiles ct ON c.class_teacher_id = ct.id
       LEFT JOIN learners l ON l.class_id = c.id AND l.status = 'active'
       LEFT JOIN class_subjects cs ON cs.class_id = c.id
       GROUP BY c.id, c.name, c.grade, c.stream, c.section, c.created_at, ct.id, ct.full_name
       ORDER BY c.grade ASC, c.name ASC`
    );
    const classes = visibleClassesFor(user, allClasses);

    const teachers = await queryAll(
      `SELECT id, full_name FROM profiles WHERE role = 'teacher' AND status = 'active' ORDER BY full_name ASC`
    );

    const canManage = MANAGE_ROLES.includes(req.session.user.role);
    const isTeacher = ['teacher', 'senior_teacher'].includes(req.session.user.role);
    for (const cls of classes) {
      cls.can_mark = !isTeacher || await canAccessClass(req.session.user.id, cls.id);
    }

    res.render('classes/list.njk', {
      title: 'Classes Management',
      classes,
      teachers,
      gradeOptions: Array.from({ length: 10 }, (_, grade) => grade),
      canManage,
      sectionLabel: sectionLabel(user.section),
      flash_success: req.query.created ? 'Class created successfully.' : null
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /classes - Create class. Director, HT, Developer.
// ---------------------------------------------------------------------------
router.post('/', requireAuth, requireRole(...MANAGE_ROLES), async (req, res, next) => {
  try {
    const { name, grade, stream, class_teacher_id } = req.body;

    if (!name || !name.trim()) {
      return res.redirect('/classes?error=Class+name+is+required');
    }

    const parsedGrade = String(grade ?? '').trim() === '' ? NaN : Number(grade);
    if (!Number.isInteger(parsedGrade) || parsedGrade < 0 || parsedGrade > 9) {
      return res.redirect('/classes?error=Choose+a+valid+grade');
    }

    const existing = await queryOne('SELECT id FROM classes WHERE name = $1', [name.trim()]);
    if (existing) {
      return res.redirect('/classes?error=A+class+with+this+name+already+exists');
    }

    const newClass = await queryOne(
      `INSERT INTO classes (name, grade, stream, class_teacher_id)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [
        name.trim(),
        parsedGrade,
        stream?.trim() || null,
        class_teacher_id || null
      ]
    );

    await logAudit(req.session.user.id, 'CREATE_CLASS', 'classes', newClass.id, null, {
      name: name.trim(),
      grade,
      class_teacher_id
    });

    res.redirect('/classes?created=1');
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /classes/subjects (or mapped under /subjects) - List subjects
// Note: We also support /classes/subjects and we will export router
// ---------------------------------------------------------------------------
router.get('/subjects', requireAuth, requireRole(...ALL_STAFF_ROLES), async (req, res, next) => {
  try {
    const subjects = await queryAll(
      `SELECT s.id, s.name, s.code,
              COUNT(DISTINCT cs.class_id) AS class_count
       FROM subjects s
       LEFT JOIN class_subjects cs ON s.id = cs.subject_id
       GROUP BY s.id, s.name, s.code
       ORDER BY s.name ASC`
    );

    const canManage = MANAGE_ROLES.includes(req.session.user.role);

    res.render('classes/subjects.njk', {
      title: 'Subjects List',
      subjects,
      canManage
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /classes/subjects - Create subject
// ---------------------------------------------------------------------------
router.post('/subjects', requireAuth, requireRole(...MANAGE_ROLES), async (req, res, next) => {
  try {
    const { name, code } = req.body;
    if (!name || !name.trim()) {
      return res.redirect('/classes/subjects?error=Subject+name+is+required');
    }

    const newSubj = await queryOne(
      `INSERT INTO subjects (name, code)
       VALUES ($1, $2)
       ON CONFLICT (name) DO NOTHING
       RETURNING id`,
      [name.trim(), code?.trim() ? code.trim().toUpperCase() : null]
    );

    if (newSubj) {
      await logAudit(req.session.user.id, 'CREATE_SUBJECT', 'subjects', newSubj.id, null, { name, code });
    }

    res.redirect('/classes/subjects?created=1');
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /classes/:id - Class detail (learners, subjects, teachers)
// ---------------------------------------------------------------------------
router.get('/:id', requireAuth, requireRole(...ALL_STAFF_ROLES), async (req, res, next) => {
  try {
    const classId = req.params.id;

    const classItem = await queryOne(
      `SELECT c.*, ct.full_name AS class_teacher_name
       FROM classes c
       LEFT JOIN profiles ct ON c.class_teacher_id = ct.id
       WHERE c.id = $1`,
      [classId]
    );

    if (!classItem) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Class not found.', code: 404 });
    }

    // Active learners in this class
    const learners = await queryAll(
      `SELECT l.id, l.admission_no, l.full_name, l.gender, l.dob, l.status, l.photo_path
       FROM learners l
       WHERE l.class_id = $1
       ORDER BY l.admission_no ASC`,
      [classId]
    );

    // Subjects and assigned teachers in this class
    const classSubjects = await queryAll(
      `SELECT cs.id AS class_subject_id, s.id AS subject_id, s.name AS subject_name, s.code AS subject_code,
              t.id AS teacher_id, t.full_name AS teacher_name
       FROM class_subjects cs
       JOIN subjects s ON cs.subject_id = s.id
       LEFT JOIN profiles t ON cs.teacher_id = t.id
       WHERE cs.class_id = $1
       ORDER BY s.name ASC`,
      [classId]
    );

    // All available subjects (for adding to class)
    const allSubjects = await queryAll(`SELECT id, name, code FROM subjects ORDER BY name ASC`);

    // All teachers
    const teachers = await queryAll(
      `SELECT id, full_name FROM profiles WHERE role = 'teacher' AND status = 'active' ORDER BY full_name ASC`
    );

    const canManage = MANAGE_ROLES.includes(req.session.user.role);
    const user = req.session.user;
    const isTeacher = ['teacher', 'senior_teacher'].includes(user.role);
    const canMark = !isTeacher || await require('../middleware/auth').canAccessClass(user.id, classId);

    res.render('classes/detail.njk', {
      title: `${classItem.name} - Class Details`,
      cls: classItem,
      learners,
      classSubjects,
      allSubjects,
      teachers,
      canManage,
      canMark,
      flash_success: req.query.assigned ? 'Teacher assigned successfully.' : null
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /classes/:id/assign-teacher - Assign teacher to subject in class
// ---------------------------------------------------------------------------
router.post('/:id/assign-teacher', requireAuth, requireRole(...MANAGE_ROLES), async (req, res, next) => {
  try {
    const classId = req.params.id;
    const { subject_id, teacher_id } = req.body;

    if (!subject_id) {
      if (req.accepts('json')) return res.status(400).json({ ok: false, message: 'Subject is required.' });
      return res.redirect(`/classes/${classId}?error=Subject+is+required`);
    }

    // Check if class_subjects entry already exists
    const existing = await queryOne(
      'SELECT id, teacher_id FROM class_subjects WHERE class_id = $1 AND subject_id = $2',
      [classId, subject_id]
    );

    if (existing) {
      await query(
        `UPDATE class_subjects SET teacher_id = $1, updated_at = NOW() WHERE id = $2`,
        [teacher_id || null, existing.id]
      );
      await logAudit(req.session.user.id, 'UPDATE_CLASS_TEACHER', 'class_subjects', existing.id, existing, {
        teacher_id
      });
    } else {
      const cs = await queryOne(
        `INSERT INTO class_subjects (class_id, subject_id, teacher_id) VALUES ($1, $2, $3) RETURNING id`,
        [classId, subject_id, teacher_id || null]
      );
      await logAudit(req.session.user.id, 'ASSIGN_CLASS_TEACHER', 'class_subjects', cs.id, null, {
        class_id: classId,
        subject_id,
        teacher_id
      });
    }

    if (req.accepts('json')) {
      const teacher = teacher_id ? await queryOne('SELECT full_name FROM profiles WHERE id = $1', [teacher_id]) : null;
      return res.json({ ok: true, subject_id, teacher_id: teacher_id || '', teacher_name: teacher?.full_name || '', message: 'Assignment saved.' });
    }
    return res.redirect(`/classes/${classId}?assigned=1`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
