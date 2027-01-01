const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll, transaction } = require('../db/connection');
const { requireAuth, requireRole, logAudit } = require('../middleware/auth');
const { notifyUsers } = require('../lib/notifications');
const { getCurrentSchoolYear } = require('../lib/school-year');
const {
  REGISTER_ACCESS_ROLES,
  getRegisterFilename,
  isIsoDate,
  loadClassRegisters,
  normalizeWeeks,
  generateRegisterDocx,
  generateRegisterPdf,
  generateRegisterXlsx
} = require('../lib/class_register');

const STAFF_ROLES = ['developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary', 'accountant', 'teacher'];
const MANAGER_ROLES = ['deputy', 'senior_teacher', 'head_teacher', 'director'];
const TEACHER_ROLES = ['teacher', 'senior_teacher'];

const AUDIT_ACTIONS = {
  submit: 'SUBMIT_ATTENDANCE_REGISTER',
  teacher_edit: 'EDIT_ATTENDANCE_REGISTER',
  manager_amend: 'AMEND_ATTENDANCE_REGISTER',
  confirm: 'CONFIRM_ATTENDANCE_REGISTER'
};
const CLASS_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function classRegisterFilters(req) {
  const classId = String(req.query.class_id || 'all');
  const yearValue = String(req.query.year || '');
  const termValue = String(req.query.term || '');
  const streamValue = String(req.query.stream || 'all');
  const termStart = String(req.query.term_start || '');
  const termEnd = String(req.query.term_end || '');
  return {
    classId: classId === 'all' || CLASS_ID_PATTERN.test(classId) ? classId : 'invalid',
    stream: streamValue === 'all' ? 'all' : streamValue.slice(0, 80),
    term: ['1', '2', '3'].includes(termValue) ? termValue : '',
    year: /^\d{4}$/.test(yearValue) ? yearValue : String(getCurrentSchoolYear()),
    weeks: normalizeWeeks(req.query.weeks),
    termStart: isIsoDate(termStart) ? termStart : '',
    termEnd: isIsoDate(termEnd) ? termEnd : '',
    type: 'class_attendance'
  };
}

function classRegisterQuery(filters, extra = {}) {
  return new URLSearchParams({
    class_id: filters.classId,
    stream: filters.stream,
    term: filters.term,
    year: filters.year,
    weeks: filters.weeks ? String(filters.weeks) : '',
    term_start: filters.termStart,
    term_end: filters.termEnd,
    type: filters.type,
    ...extra
  }).toString();
}

function attendanceStatusFor(attendance, learnerId) {
  const raw = attendance && attendance[learnerId];
  // The responsive register has a mobile card and a desktop row. Browsers
  // submit both controls; accept them only when the synchronized values agree.
  const values = Array.isArray(raw) ? raw : [raw];
  const meaningful = values.filter(value => value !== '' && value != null);
  if (!meaningful.length || meaningful.some(value => value !== meaningful[0])) return '';
  return ['present', 'absent', 'sick', 'late', 'excused'].includes(meaningful[0]) ? meaningful[0] : '';
}

function hasInvalidAttendanceStatus(attendance) {
  if (attendance == null) return false;
  if (typeof attendance !== 'object' || Array.isArray(attendance)) return true;
  return Object.values(attendance).some(raw => {
    const values = Array.isArray(raw) ? raw : [raw];
    const meaningful = values.filter(value => value !== '' && value != null);
    return meaningful.some(value => !['present', 'absent', 'sick', 'late', 'excused'].includes(value))
      || (meaningful.length > 1 && meaningful.some(value => value !== meaningful[0]));
  });
}

function formatTime(value) {
  if (!value) return '';
  return new Date(value).toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Read a register plus its per-learner marks so edits can be audited. */
async function registerSnapshot(runner, registerId) {
  if (!registerId) {
    return { status: 'not_started', submitted_at: null, confirmed_at: null, marks: {} };
  }
  const regRes = await runner.query(
    `SELECT submitted_at, confirmed_at FROM attendance_registers WHERE id = $1`, [registerId]
  );
  const marksRes = await runner.query(
    `SELECT learner_id, status FROM attendance_records WHERE register_id = $1 ORDER BY learner_id`, [registerId]
  );
  const row = regRes.rows[0] || {};
  const marks = {};
  for (const r of marksRes.rows) marks[String(r.learner_id)] = r.status;
  return {
    status: row.confirmed_at ? 'confirmed' : (row.submitted_at ? 'submitted' : 'draft'),
    submitted_at: row.submitted_at ? new Date(row.submitted_at).toISOString() : null,
    confirmed_at: row.confirmed_at ? new Date(row.confirmed_at).toISOString() : null,
    marks
  };
}

/** Write both the simple audit_log entry and the structured amendment row. */
async function writeAmendment(req, { registerId, classId, registerDate, action, reason, before, after }) {
  const user = req.session.user;
  const time = new Date().toISOString();
  const beforeJson = {
    old_status: before.status,
    new_status: after.status,
    changed_at: time,
    teacher_name: user.full_name,
    submitted_at: before.submitted_at,
    marks: before.marks
  };
  const afterJson = {
    old_status: before.status,
    new_status: after.status,
    changed_at: time,
    teacher_name: user.full_name,
    submitted_at: after.submitted_at,
    marks: after.marks,
    reason: reason || null
  };
  await logAudit(user.id, AUDIT_ACTIONS[action] || action.toUpperCase(),
    'attendance_registers', registerId, beforeJson, afterJson);
  await query(
    `INSERT INTO attendance_amendments
       (register_id, class_id, register_date, actor_id, actor_name, action, reason, old_status, new_status, old_data, new_data)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [registerId, classId, registerDate, user.id, user.full_name, action,
     reason || null, before.status, after.status,
     JSON.stringify(beforeJson), JSON.stringify(afterJson)]
  );
}

function accessDenied(res, message) {
  return res.status(403).render('error.njk', { title: 'Access Denied', code: 403, message });
}

// DEC-054: the Secretary observes and downloads registers but never marks them.
function denySecretaryWrite(req, res, next) {
  if (req.session?.user?.role === 'secretary') {
    return accessDenied(res, 'Secretaries have view only access to attendance registers.');
  }
  return next();
}

// ---------------------------------------------------------------------------
// GET /attendance/register - Redirect helper for dashboard quick links
// ---------------------------------------------------------------------------
router.get('/register', requireAuth, requireRole(...STAFF_ROLES), (req, res) => {
  if (req.query.class_id) {
    return res.redirect(`/attendance/${req.query.class_id}`);
  }
  return res.redirect('/attendance');
});

// ---------------------------------------------------------------------------
// GET /attendance - Select class for today's register. Teacher sees own classes.
// ---------------------------------------------------------------------------
router.get('/', requireAuth, requireRole(...STAFF_ROLES), async (req, res, next) => {
  try {
    const user = req.session.user;
    const today = new Date().toISOString().split('T')[0];

    let classes;
    if (['teacher', 'senior_teacher'].includes(user.role)) {
      // Teacher sees classes where they are class teacher OR teaching a subject
      classes = await queryAll(
        `SELECT DISTINCT c.id, c.name, c.grade, c.stream,
                CASE WHEN c.class_teacher_id = $1 THEN true ELSE false END AS is_class_teacher,
                ar.id AS register_id,
                ar.date AS register_date,
                 ar.confirmed_at,
                 ar.submitted_at,
                 TO_CHAR(ar.submitted_at AT TIME ZONE 'Africa/Nairobi', 'HH24:MI') AS submitted_time,
                (SELECT COUNT(*) FROM attendance_records rec WHERE rec.register_id = ar.id) AS marked_count,
                (SELECT COUNT(*) FROM learners l WHERE l.class_id = c.id AND l.status = 'active') AS total_learners
         FROM classes c
         LEFT JOIN class_subjects cs ON c.id = cs.class_id
         LEFT JOIN attendance_registers ar ON c.id = ar.class_id AND ar.date = $2
         WHERE c.class_teacher_id = $1
         ORDER BY c.grade ASC, c.name ASC`,
        [user.id, today]
      );
    } else {
      // Admin/HT/Deputy/Secretary sees all classes
      classes = await queryAll(
        `SELECT c.id, c.name, c.grade, c.stream,
                ct.full_name AS class_teacher_name,
                ar.id AS register_id,
                ar.date AS register_date,
                 ar.confirmed_at,
                 ar.submitted_at,
                 TO_CHAR(ar.submitted_at AT TIME ZONE 'Africa/Nairobi', 'HH24:MI') AS submitted_time,
                (SELECT COUNT(*) FROM attendance_records rec WHERE rec.register_id = ar.id) AS marked_count,
                (SELECT COUNT(*) FROM learners l WHERE l.class_id = c.id AND l.status = 'active') AS total_learners
         FROM classes c
         LEFT JOIN profiles ct ON c.class_teacher_id = ct.id
         LEFT JOIN attendance_registers ar ON c.id = ar.class_id AND ar.date = $1
         ORDER BY c.grade ASC, c.name ASC`,
        [today]
      );
    }

    res.render('attendance/select.njk', {
      title: 'Attendance Register Selection',
      classes,
      today,
      canViewClassRegisters: REGISTER_ACCESS_ROLES.includes(user.role),
      canViewDashboard: ['deputy', 'senior_teacher', 'head_teacher', 'director', 'developer'].includes(user.role)
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /attendance/dashboard - Deputy/HT dashboard: attendance rate per class for selected week, classes with no register today.
// Must be defined before /attendance/:classId to prevent route conflict!
// ---------------------------------------------------------------------------
router.get('/dashboard', requireAuth, requireRole('deputy', 'senior_teacher', 'head_teacher', 'director', 'developer'), async (req, res, next) => {
  try {
    const today = new Date().toISOString().split('T')[0];

    const requestedDate = String(req.query.date || '');
    const targetDate = isIsoDate(requestedDate) ? requestedDate : today;

    // 1. Classes with no register taken today
    const missingRegisterToday = await queryAll(
      `SELECT c.id, c.name, c.grade, ct.full_name AS class_teacher_name, ct.phone AS teacher_phone
       FROM classes c
       LEFT JOIN profiles ct ON c.class_teacher_id = ct.id
       WHERE c.id NOT IN (
         SELECT class_id FROM attendance_registers WHERE date = $1
       )
       ORDER BY c.grade ASC, c.name ASC`,
      [targetDate]
    );

    // 2. Weekly statistics (past 7 days ending at targetDate)
    const classStats = await queryAll(
      `SELECT c.id AS class_id, c.name AS class_name, c.grade,
              COUNT(DISTINCT ar.id) AS days_recorded,
              COUNT(rec.id) AS total_marks,
              COUNT(CASE WHEN rec.status = 'present' THEN 1 END) AS present_count,
              COUNT(CASE WHEN rec.status = 'absent' THEN 1 END) AS absent_count,
              COUNT(CASE WHEN rec.status = 'sick' THEN 1 END) AS sick_count,
              ROUND(
                (COUNT(CASE WHEN rec.status = 'present' THEN 1 END)::DECIMAL / 
                NULLIF(COUNT(rec.id), 0)) * 100
              ) AS attendance_rate
       FROM classes c
       LEFT JOIN attendance_registers ar ON c.id = ar.class_id 
            AND ar.date >= ($1::date - INTERVAL '6 days') 
            AND ar.date <= $1::date
       LEFT JOIN attendance_records rec ON ar.id = rec.register_id
       GROUP BY c.id, c.name, c.grade
       ORDER BY c.grade ASC, c.name ASC`,
      [targetDate]
    );

    // 3. School-wide attendance rate today
    const todaySchoolSummary = await queryOne(
      `SELECT 
         COUNT(rec.id) AS total_marked,
         COUNT(CASE WHEN rec.status = 'present' THEN 1 END) AS present_count,
         COUNT(CASE WHEN rec.status = 'absent' THEN 1 END) AS absent_count,
         COUNT(CASE WHEN rec.status = 'sick' THEN 1 END) AS sick_count
       FROM attendance_registers ar
       JOIN attendance_records rec ON ar.id = rec.register_id
       WHERE ar.date = $1`,
       [targetDate]
    );

    const totalMarked = parseInt(todaySchoolSummary?.total_marked || 0, 10);
    const presentCount = parseInt(todaySchoolSummary?.present_count || 0, 10);
    const todayRate = totalMarked > 0 ? Math.round((presentCount / totalMarked) * 100) : 0;

    res.render('attendance/dashboard.njk', {
      title: 'Attendance Dashboard',
      today,
      targetDate,
      missingRegisterToday,
      classStats,
      todaySummary: {
        totalMarked,
        presentCount,
        absentCount: parseInt(todaySchoolSummary?.absent_count || 0, 10),
        sickCount: parseInt(todaySchoolSummary?.sick_count || 0, 10),
        rate: todayRate
      },
      canViewClassRegisters: REGISTER_ACCESS_ROLES.includes(req.session.user.role)
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /attendance/learner/:learnerId - Learner's own attendance record. Learner/parent/staff.
// ---------------------------------------------------------------------------
router.get('/learner/:learnerId', requireAuth, async (req, res, next) => {
  try {
    let learnerId = req.params.learnerId;
    const user = req.session.user;

    if (learnerId === 'me' && user.role === 'learner') {
      const own = await queryOne('SELECT id FROM learners WHERE user_id=$1 AND status=\'active\'', [user.id]);
      if (!own) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Learner record not found.', code: 404 });
      learnerId = own.id;
    } else if (learnerId === 'me' && user.role === 'parent') {
      const linked = await queryOne(
        `SELECT l.id FROM guardians g JOIN learner_guardians lg ON lg.guardian_id=g.id
         JOIN learners l ON l.id=lg.learner_id WHERE g.user_id=$1 AND l.status='active'
           AND ($2::text IS NULL OR l.id::text=$2) ORDER BY l.full_name LIMIT 1`,
        [user.id, req.query.learner_id || null]
      );
      if (!linked) return res.status(404).render('error.njk', { title: 'Not Found', message: 'No linked learner was found.', code: 404 });
      learnerId = linked.id;
    }

    // Authorization check
    if (user.role === 'learner') {
      const myLearner = await queryOne('SELECT id FROM learners WHERE user_id = $1', [user.id]);
      if (!myLearner || myLearner.id !== learnerId) {
        return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can only view your own attendance.', code: 403 });
      }
    } else if (user.role === 'parent') {
      const parentGuardian = await queryOne('SELECT id FROM guardians WHERE user_id = $1', [user.id]);
      if (!parentGuardian) {
        return res.status(403).render('error.njk', { title: 'Access Denied', message: 'No guardian profile found.', code: 403 });
      }
      const link = await queryOne('SELECT id FROM learner_guardians WHERE learner_id = $1 AND guardian_id = $2', [
        learnerId,
        parentGuardian.id
      ]);
      if (!link) {
        return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can only view your child attendance.', code: 403 });
      }
    }

    const learner = await queryOne(
      `SELECT l.*, c.name AS class_name
       FROM learners l
       LEFT JOIN classes c ON l.class_id = c.id
       WHERE l.id = $1`,
      [learnerId]
    );

    if (!learner) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Learner not found.', code: 404 });
    }

    const records = await queryAll(
      `SELECT ar.id, reg.date, ar.status
       FROM attendance_records ar
       JOIN attendance_registers reg ON ar.register_id = reg.id
       WHERE ar.learner_id = $1
       ORDER BY reg.date DESC`,
      [learnerId]
    );

    const totalDays = records.length;
    const presentDays = records.filter(r => r.status === 'present').length;
    const absentDays = totalDays - presentDays;
    const rate = totalDays > 0 ? Math.round((presentDays / totalDays) * 100) : 100;

    res.render('learners/profile.njk', {
      title: `${learner.full_name} - Attendance Record`,
      learner,
      recentAttendance: records,
      attSummary: { totalDays, presentDays, absentDays, attendanceRate: rate },
      canEdit: false,
      canViewFinance: false
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /attendance/daily-register - Daily Register View & Status (Secretary, HT, Director)
// ---------------------------------------------------------------------------
const REGISTER_ROLES = ['secretary', 'head_teacher', 'director', 'developer'];

router.get('/daily-register', requireAuth, requireRole(...REGISTER_ROLES), async (req, res, next) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const targetDate = req.query.date || today;
    const fakeTime = req.query.fake_time || null;

    const {
      getDailyRegisterStatus,
      compileDailyRegister
    } = require('../lib/daily_register');

    const status = await getDailyRegisterStatus(targetDate, fakeTime);
    const registerData = await compileDailyRegister(targetDate);

    res.render('attendance/daily-register.njk', {
      title: 'Daily School Attendance Register',
      targetDate,
      status,
      registerData,
      isSecretary: req.session.user.role === 'secretary'
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /attendance/daily-register/download - Download Excel or printable A4
// ---------------------------------------------------------------------------
router.get('/daily-register/download', requireAuth, requireRole(...REGISTER_ROLES), async (req, res, next) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const targetDate = req.query.date || today;
    const format = req.query.format || 'excel';

    const {
      compileDailyRegister,
      generateRegisterExcel,
      recordRegisterDownload
    } = require('../lib/daily_register');
    const { createDailyRegisterPdf } = require('../lib/daily-register-pdf');

    const registerData = await compileDailyRegister(targetDate);
    await recordRegisterDownload(targetDate, req.session.user.id, format);

    if (format === 'excel') {
      const buffer = await generateRegisterExcel(registerData);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="MaryRoyal_DailyRegister_${targetDate}.xlsx"`);
      return res.send(buffer);
    } else if (format === 'pdf') {
      const buffer = await createDailyRegisterPdf({ ...registerData, summaryOnly: true }, req.app.locals.schoolName, req.app.locals.schoolIdentity);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="MaryRoyal_DailyRegister_${targetDate}.pdf"`);
      return res.send(buffer);
    } else {
      return res.render('attendance/daily-register-print.njk', {
        title: `Daily Attendance Register - ${targetDate}`,
        targetDate,
        registerData,
        downloadedBy: req.session.user.full_name
      });
    }
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /attendance/:classId - Register for today (list learners, present/absent toggles)
// ---------------------------------------------------------------------------
router.get('/class-register', requireAuth, requireRole(...REGISTER_ACCESS_ROLES), async (req, res, next) => {
  try {
    const filters = classRegisterFilters(req);
    if (filters.classId === 'invalid') {
      return res.status(400).render('error.njk', {
        title: 'Invalid Class',
        message: 'Choose a valid class to view its register.',
        code: 400
      });
    }

    const [registers, classOptions, streamRows] = await Promise.all([
      loadClassRegisters(filters),
      queryAll(
        `SELECT c.id, c.name, c.grade, c.stream
         FROM classes c
         ORDER BY c.grade NULLS LAST, c.name`
      ),
      queryAll(`SELECT DISTINCT stream FROM classes WHERE stream IS NOT NULL AND stream <> '' ORDER BY stream`)
    ]);
    // A class can be opened for review before term length and dates are set.
    // Keep the roster preview available; those fields are required only for exports.
    const selectedRegister = filters.classId === 'all' ? null : registers[0] || null;
    const queryForClass = classId => classRegisterQuery({ ...filters, classId });
    const exportLinks = {
      pdf: `/attendance/class-register/export?${classRegisterQuery(filters, { format: 'pdf' })}`,
      pdfView: `/attendance/class-register/export?${classRegisterQuery(filters, { format: 'pdf', view: '1' })}`,
      docx: `/attendance/class-register/export?${classRegisterQuery(filters, { format: 'docx' })}`,
      xlsx: `/attendance/class-register/export?${classRegisterQuery(filters, { format: 'xlsx' })}`
    };
    const hasTermRange = Boolean(filters.termStart && filters.termEnd && filters.termStart <= filters.termEnd);
    const canExport = Boolean(filters.term && filters.weeks && hasTermRange && registers.length);

    res.render('attendance/class-register.njk', {
      title: 'Class Attendance Registers',
      filters,
      registers,
      classOptions,
      selectedRegister,
      exportLinks,
      queryForClass,
      poBox: req.app.locals.schoolIdentity?.poBox,
      streams: streamRows.map(row => row.stream),
      canExport,
      exportNotice: !filters.term
        ? 'Select a term to enable register exports.'
        : !filters.weeks
          ? 'Enter the actual number of weeks in this term.'
          : !hasTermRange
            ? 'Enter the term start and end dates to include saved attendance marks.'
            : !registers.length
              ? 'No matching classes are available to export.'
              : '',
      missingLearnerCount: registers.reduce((sum, register) => sum + register.missingLearners.length, 0),
      classCount: registers.length
    });
  } catch (err) {
    next(err);
  }
});

router.get('/class-register/export', requireAuth, requireRole(...REGISTER_ACCESS_ROLES), async (req, res, next) => {
  try {
    const filters = classRegisterFilters(req);
    if (filters.classId === 'invalid') {
      return res.status(400).render('error.njk', {
        title: 'Invalid Class',
        message: 'Choose a valid class before exporting a register.',
        code: 400
      });
    }
    if (!filters.term) {
      return res.status(400).render('error.njk', {
        title: 'Term Required',
        message: 'Select the school term before exporting class registers.',
        code: 400
      });
    }
    if (!filters.weeks) {
      return res.status(400).render('error.njk', {
        title: 'Term Length Required',
        message: 'Enter the actual number of weeks in the selected term.',
        code: 400
      });
    }
    if (!filters.termStart || !filters.termEnd || filters.termStart > filters.termEnd) {
      return res.status(400).render('error.njk', {
        title: 'Term Dates Required',
        message: 'Enter valid term start and end dates to include saved attendance marks.',
        code: 400
      });
    }

    const format = String(req.query.format || '').toLowerCase();
    if (!['pdf', 'docx', 'xlsx'].includes(format)) {
      return res.status(400).render('error.njk', {
        title: 'Invalid Format',
        message: 'Choose PDF, DOCX or XLSX to export class registers.',
        code: 400
      });
    }
    const registers = await loadClassRegisters(filters);
    if (!registers.length) {
      return res.status(404).render('error.njk', {
        title: 'No Registers Found',
        message: 'There are no classes matching the selected register filters.',
        code: 404
      });
    }

    const user = req.session.user;
    const actor = {
      name: user.full_name || user.username || 'School management',
      role: user.role
    };
    const output = format === 'pdf'
      ? await generateRegisterPdf(registers, actor)
      : format === 'docx'
        ? await generateRegisterDocx(registers, actor)
        : await generateRegisterXlsx(registers);
    const filename = getRegisterFilename(registers, filters, format);
    const generatedAt = new Date().toISOString();
    await logAudit(user.id, req.query.view === '1' && format === 'pdf' ? 'VIEW_CLASS_REGISTER_PDF' : 'DOWNLOAD_CLASS_REGISTER',
      'attendance_registers', registers.length === 1 ? registers[0].id : null, null, {
        class_id: registers.length === 1 ? registers[0].id : 'all',
        class: registers.length === 1 ? registers[0].className : 'All classes',
        classes: registers.map(register => ({
          id: register.id,
          name: register.className,
          stream: register.stream
        })),
        stream: filters.stream,
        term: filters.term,
        year: filters.year,
        weeks: filters.weeks,
        format,
        role: user.role,
        generated_at: generatedAt
      });

    const mimeTypes = {
      pdf: 'application/pdf',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    };
    res.setHeader('Content-Type', mimeTypes[format]);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `${req.query.view === '1' && format === 'pdf' ? 'inline' : 'attachment'}; filename="${filename}"`
    );
    return res.send(output);
  } catch (err) {
    next(err);
  }
});

router.get('/:classId', requireAuth, requireRole(...STAFF_ROLES), async (req, res, next) => {
  try {
    const classId = req.params.classId;
    const selectedDate = req.query.date || new Date().toISOString().split('T')[0];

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
    const user = req.session.user;
    const isClassTeacher = classItem.class_teacher_id === user.id;
    const isManager = MANAGER_ROLES.includes(user.role);
    const secretaryViewOnly = user.role === 'secretary';

    if (TEACHER_ROLES.includes(user.role) && !isClassTeacher) {
      // A subject teacher is not an intruder: show a calm, action-free state
      // instead of an error page. Managers keep their existing view access.
      return res.render('attendance/not-your-class.njk', {
        title: 'Not Your Class - Attendance',
        cls: classItem,
        selectedDate
      });
    }

    // Existing register for this date if already taken
    const existingRegister = await queryOne(
      `SELECT ar.id, ar.date, ar.taken_by, ar.submitted_at, ar.confirmed_at, ar.confirmed_by,
              p.full_name AS confirmed_by_name
       FROM attendance_registers ar
       LEFT JOIN profiles p ON p.id = ar.confirmed_by
       WHERE ar.class_id = $1 AND ar.date = $2`,
      [classId, selectedDate]
    );

    // Fetch all active learners in class with their attendance status for this date
    const learners = await queryAll(
      `SELECT l.id, l.admission_no, l.full_name, l.photo_path,
              COALESCE(ar.status, '') AS status
       FROM learners l
       LEFT JOIN attendance_registers reg ON reg.class_id = l.class_id AND reg.date = $2
       LEFT JOIN attendance_records ar ON ar.register_id = reg.id AND ar.learner_id = l.id
       WHERE l.class_id = $1 AND l.status = 'active'
       ORDER BY l.admission_no ASC`,
      [classId, selectedDate]
    );

    const isConfirmed = !!(existingRegister && existingRegister.confirmed_at);
    const isSubmitted = !!(existingRegister && existingRegister.submitted_at);
    const canEdit = !secretaryViewOnly && !isConfirmed && (isClassTeacher || isManager);
    const canConfirm = isManager && !isConfirmed && isSubmitted;
    const canAmend = isManager && isConfirmed;
    if (canEdit) {
      learners.forEach(learner => {
        if (!learner.status) learner.status = 'present';
      });
    }

    const presentCount = learners.filter(learner => learner.status === 'present').length;
    const absentCount = learners.filter(learner => learner.status === 'absent').length;
    const sickCount = learners.filter(learner => learner.status === 'sick').length;
    const lateCount = learners.filter(learner => learner.status === 'late').length;
    const excusedCount = learners.filter(learner => learner.status === 'excused').length;
    const dailySummary = {
      total: learners.length,
      present: presentCount,
      absent: absentCount,
      sick: sickCount,
      late: lateCount,
      excused: excusedCount,
      unmarked: learners.length - presentCount - absentCount - sickCount - lateCount - excusedCount
    };

    res.render('attendance/register.njk', {
      title: `Daily Attendance - ${classItem.name}`,
      cls: classItem,
      learners,
      dailySummary,
      selectedDate,
      isExisting: !!existingRegister,
      isSubmitted,
      submittedAt: formatTime(existingRegister?.submitted_at),
      confirmedByName: existingRegister?.confirmed_by_name || null,
      isConfirmed,
      isClassTeacher,
      isManager,
      canEdit,
      canConfirm,
      canAmend,
      secretaryViewOnly,
      flash_success: req.query.saved
        ? 'Attendance register saved successfully!'
        : (req.query.amended ? 'Register amendment saved with reason.' : null),
      locked: req.query.locked === '1'
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /attendance/:classId - Class teacher saves / re-edits a register.
// A submitted register stays editable until a manager confirms it.
// ---------------------------------------------------------------------------
router.post('/:classId', requireAuth, requireRole(...STAFF_ROLES), denySecretaryWrite, async (req, res, next) => {
  try {
    const classId = req.params.classId;
    const { date, attendance } = req.body; // attendance is an object { [learnerId]: status }
    const registerDate = date || new Date().toISOString().split('T')[0];
    const user = req.session.user;
    if (hasInvalidAttendanceStatus(attendance)) {
      return res.status(400).render('error.njk', {
        title: 'Invalid attendance mark',
        message: 'Choose a valid attendance status for each learner.',
        code: 400
      });
    }

    if (TEACHER_ROLES.includes(user.role)) {
      const owned = await queryOne('SELECT class_teacher_id FROM classes WHERE id = $1', [classId]);
      if (!owned || owned.class_teacher_id !== user.id) {
        return accessDenied(res,
          'Only the assigned class teacher can mark or edit this register. Subject teachers cannot edit registers for classes they do not lead.');
      }
    } else if (!MANAGER_ROLES.includes(user.role)) {
      return accessDenied(res,
        'Only the assigned class teacher or a Deputy, Head Teacher or Director can edit this register.');
    }

    const existing = await queryOne(
      `SELECT id, confirmed_at FROM attendance_registers WHERE class_id = $1 AND date = $2`,
      [classId, registerDate]
    );
    if (existing?.confirmed_at) {
      return res.redirect(`/attendance/${classId}?date=${encodeURIComponent(registerDate)}&locked=1`);
    }

    let registerId;
    let before;
    let after;
    await transaction(async (client) => {
      const regRes = await client.query(
        `SELECT id FROM attendance_registers WHERE class_id = $1 AND date = $2`,
        [classId, registerDate]
      );
      registerId = regRes.rows[0]?.id || null;
      before = await registerSnapshot(client, registerId);

      if (registerId) {
        await client.query(
          `UPDATE attendance_registers SET taken_by = $1, submitted_at = COALESCE(submitted_at, NOW()), updated_at = NOW() WHERE id = $2`,
          [user.id, registerId]
        );
      } else {
        const insRes = await client.query(
          `INSERT INTO attendance_registers (class_id, date, taken_by, submitted_at) VALUES ($1, $2, $3, NOW()) RETURNING id`,
          [classId, registerDate, user.id]
        );
        registerId = insRes.rows[0].id;
      }

      const learnersRes = await client.query(
        `SELECT id FROM learners WHERE class_id = $1 AND status = 'active'`,
        [classId]
      );

      for (const learner of learnersRes.rows) {
        // The mark set is Present by default, so saving a newly opened register
        // without touching an individual learner still records the whole class.
        const status = attendanceStatusFor(attendance, learner.id) || 'present';
        await client.query(
          `INSERT INTO attendance_records (register_id, learner_id, status)
           VALUES ($1, $2, $3)
           ON CONFLICT (register_id, learner_id)
           DO UPDATE SET status = EXCLUDED.status`,
          [registerId, learner.id, status]
        );
      }

      after = await registerSnapshot(client, registerId);
    });

    const action = before.status === 'not_started' || before.status === 'draft'
      ? 'submit'
      : (MANAGER_ROLES.includes(user.role) ? 'manager_amend' : 'teacher_edit');
    await writeAmendment(req, { registerId, classId, registerDate, action, reason: null, before, after });

    res.redirect(`/attendance/${classId}?date=${encodeURIComponent(registerDate)}&saved=1`);
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /attendance/:classId/amend - Manager amendment of a confirmed register.
// Requires a mandatory reason; the class teacher can never use this route.
// ---------------------------------------------------------------------------
router.post('/:classId/amend', requireAuth, requireRole(...MANAGER_ROLES), async (req, res, next) => {
  try {
    const classId = req.params.classId;
    const registerDate = req.body.date || new Date().toISOString().split('T')[0];
    const reason = (req.body.reason || '').trim();
    if (!reason) {
      return res.status(400).render('error.njk', {
        title: 'Reason required', code: 400,
        message: 'A reason is required to amend a confirmed register.'
      });
    }
    const { date, attendance } = req.body;
    if (hasInvalidAttendanceStatus(attendance)) {
      return res.status(400).render('error.njk', {
        title: 'Invalid attendance mark',
        message: 'Choose a valid attendance status for each learner.',
        code: 400
      });
    }

    const existing = await queryOne(
      `SELECT id, confirmed_at FROM attendance_registers WHERE class_id = $1 AND date = $2`,
      [classId, registerDate]
    );
    if (!existing) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Register not found.', code: 404 });
    }

    let registerId;
    let before;
    let after;
    await transaction(async (client) => {
      registerId = existing.id;
      before = await registerSnapshot(client, registerId);

      const learnersRes = await client.query(
        `SELECT id FROM learners WHERE class_id = $1 AND status = 'active'`,
        [classId]
      );
      for (const learner of learnersRes.rows) {
        const status = attendanceStatusFor(attendance, learner.id);
        if (!status) continue;
        await client.query(
          `INSERT INTO attendance_records (register_id, learner_id, status)
           VALUES ($1, $2, $3)
           ON CONFLICT (register_id, learner_id)
           DO UPDATE SET status = EXCLUDED.status`,
          [registerId, learner.id, status]
        );
      }
      await client.query(`UPDATE attendance_registers SET updated_at = NOW() WHERE id = $1`, [registerId]);
      after = await registerSnapshot(client, registerId);
    });

    await writeAmendment(req, {
      registerId, classId, registerDate, action: 'manager_amend', reason, before, after
    });

    const notify = await queryOne('SELECT taken_by FROM attendance_registers WHERE id = $1', [registerId]);
    if (notify?.taken_by) {
      await notifyUsers([notify.taken_by], 'attendance',
        `Your confirmed attendance register for ${registerDate} was amended by ${req.session.user.full_name}. Reason: ${reason}`);
    }
    res.redirect(`/attendance/${classId}?date=${encodeURIComponent(registerDate)}&amended=1`);
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /attendance/:classId/confirm — Deputy/HT/Director confirms a register.
// After confirmation only /amend (with a reason) can change the marks.
// ---------------------------------------------------------------------------
router.post('/:classId/confirm', requireAuth, requireRole(...MANAGER_ROLES), async (req, res, next) => {
  try {
    const classId = req.params.classId;
    const registerDate = req.body.date || new Date().toISOString().split('T')[0];
    const beforeReg = await queryOne(
      `SELECT id, submitted_at, confirmed_at FROM attendance_registers WHERE class_id = $1 AND date = $2`,
      [classId, registerDate]
    );
    const before = await registerSnapshot({ query }, beforeReg?.id || null);
    const updated = await queryOne(
      `UPDATE attendance_registers
       SET confirmed_at = NOW(), confirmed_by = $3, updated_at = NOW()
       WHERE class_id = $1 AND date = $2 AND confirmed_at IS NULL
       RETURNING id, taken_by`,
      [classId, registerDate, req.session.user.id]
    );
    if (!updated) {
      return res.status(409).render('error.njk', {
        title: 'Register already confirmed', code: 409,
        message: 'This register is already confirmed or has not been submitted.'
      });
    }
    const after = await registerSnapshot({ query }, updated.id);
    await writeAmendment(req, {
      registerId: updated.id, classId, registerDate, action: 'confirm', reason: null, before, after
    });
    await notifyUsers([updated.taken_by], 'attendance',
      `Your attendance register for ${registerDate} was confirmed. Further changes require a Deputy, Head Teacher or Director to record a reason.`);
    res.redirect(`/attendance/${classId}?date=${encodeURIComponent(registerDate)}&confirmed=1`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
