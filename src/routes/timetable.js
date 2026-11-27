const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll, transaction } = require('../db/connection');
const { requireAuth, requireRole, logAudit } = require('../middleware/auth');

const {
  TEACHING_PERIODS, DAYS, timeToMinutes, validateTimetable, generateSmartTimetable
} = require('../lib/timetable_engine');
const {
  SECTION_KEYS, sectionOf, sectionLabel, periodsForSection, visibleClassesFor
} = require('../lib/school-sections');
const { createClassTimetablePdf } = require('../lib/class-timetable-pdf');

const MANAGE_ROLES = ['head_teacher', 'deputy', 'senior_teacher', 'developer', 'director'];

function periodsForTimetable(section, slots) {
  const byStart = new Map(periodsForSection(section).map(period => [period.start, { ...period }]));
  for (const slot of slots || []) {
    const start = String(slot.start_time).substring(0, 5);
    const period = byStart.get(start);
    if (period && !period.isBreak) period.end = String(slot.end_time).substring(0, 5);
  }
  const customStarts = [...new Set((slots || []).map(slot => String(slot.start_time).substring(0, 5)))]
    .filter(start => !byStart.has(start) || byStart.get(start).isBreak)
    .sort();
  const firstCustomLessonNumber = [...byStart.values()].filter(period => !period.isBreak).length + 1;

  customStarts.forEach((start, index) => {
    const slot = slots.find(item => String(item.start_time).substring(0, 5) === start);
    byStart.set(start, {
      start,
      end: String(slot.end_time).substring(0, 5),
      label: `Lesson ${firstCustomLessonNumber + index}`,
      isBreak: false,
      custom: true
    });
  });

  return [...byStart.values()].sort((a, b) => a.start.localeCompare(b.start));
}

// ---------------------------------------------------------------------------
// GET /timetable - View weekly timetable for user's class (learner/parent) or select class (staff)
// ---------------------------------------------------------------------------
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const user = req.session.user;

    if (user.role === 'learner') {
      const learner = await queryOne('SELECT class_id FROM learners WHERE user_id = $1', [user.id]);
      if (learner?.class_id) {
        return res.redirect(`/timetable/${learner.class_id}`);
      }
    } else if (user.role === 'parent') {
      const parentGuardian = await queryOne('SELECT id FROM guardians WHERE user_id = $1', [user.id]);
      if (parentGuardian) {
        const firstChild = await queryOne(
          `SELECT l.class_id
           FROM learners l
           JOIN learner_guardians lg ON l.id = lg.learner_id
           WHERE lg.guardian_id = $1 AND l.class_id IS NOT NULL
           LIMIT 1`,
          [parentGuardian.id]
        );
        if (firstChild?.class_id) {
          return res.redirect(`/timetable/${firstChild.class_id}`);
        }
      }
    }

    // A newly added teacher sees the timetable as soon as they are assigned a
    // class (class teacher or subject teacher). Unassigned teachers get a clear
    // empty state rather than a silently redirected, blank page.
    if (['teacher', 'senior_teacher'].includes(user.role)) {
      const own = await queryOne(
        `SELECT c.id, c.section FROM classes c
         LEFT JOIN class_subjects cs ON cs.class_id = c.id
         WHERE (c.class_teacher_id = $1 OR cs.teacher_id = $1)
           AND ($2::text IS NULL OR c.section = $2)
         ORDER BY c.grade, c.name LIMIT 1`, [user.id, user.section || null]
      );
      if (own) return res.redirect(`/timetable/${own.id}`);
      return res.render('timetable/view.njk', {
        title: 'My Timetable',
        classes: [],
        slots: [],
        cls: { name: 'No class assigned', grade: '', class_teacher_name: 'Unassigned' },
        days: DAYS,
        periods: TEACHING_PERIODS,
        grid: {},
        canManage: false,
        flash_error: 'Your timetable will appear here as soon as the Head Teacher assigns you to a class.'
      });
    }

    // Default for staff or fallback: select a class or redirect to the first class
    const classes = visibleClassesFor(user,
      await queryAll('SELECT id, name, grade, section FROM classes ORDER BY grade ASC, name ASC'));
    if (classes.length > 0) {
      return res.redirect(`/timetable/${classes[0].id}`);
    }

    res.render('timetable/view.njk', {
      title: 'Timetable',
      classes: [],
      slots: [],
      cls: null
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:classId/pdf', requireAuth, async (req, res, next) => {
  try {
    const classInfo = await queryOne(
      `SELECT c.id, c.name, c.grade, c.section, p.full_name AS class_teacher_name
       FROM classes c
       LEFT JOIN profiles p ON p.id = c.class_teacher_id
       WHERE c.id = $1`,
      [req.params.classId]
    );
    if (!classInfo) {
      return res.status(404).render('error.njk', {
        title: 'Not Found', message: 'Class not found.', code: 404
      });
    }

    const slots = await queryAll(
      `SELECT ts.day_of_week, ts.start_time, ts.end_time,
              s.name AS subject_name, p.full_name AS teacher_name
       FROM timetable_slots ts
       JOIN subjects s ON s.id = ts.subject_id
       LEFT JOIN profiles p ON p.id = ts.teacher_id
       WHERE ts.class_id = $1
       ORDER BY ts.day_of_week, ts.start_time`,
      [classInfo.id]
    );
    const section = sectionOf(classInfo);
    const periods = periodsForTimetable(section, slots);
    const days = [
      { id: 1, name: 'Monday' },
      { id: 2, name: 'Tuesday' },
      { id: 3, name: 'Wednesday' },
      { id: 4, name: 'Thursday' },
      { id: 5, name: 'Friday' }
    ];
    const pdf = await createClassTimetablePdf({
      classInfo,
      sectionLabel: sectionLabel(section),
      periods,
      days,
      slots
    });
    const safeClassName = classInfo.name.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '');
    res.type('application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeClassName}_Timetable.pdf"`);
    res.send(pdf);
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /timetable/:classId - Weekly timetable grid (Mon-Fri, time slots)
// ---------------------------------------------------------------------------
router.get('/:classId', requireAuth, async (req, res, next) => {
  try {
    const classId = req.params.classId;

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

    const section = sectionOf(classItem);
    const allClasses = visibleClassesFor(req.session.user,
      await queryAll('SELECT id, name, grade, section FROM classes ORDER BY grade ASC, name ASC'));
    const sectionOptions = SECTION_KEYS.map(key => {
      const sectionClasses = allClasses.filter(item => sectionOf(item) === key);
      return {
        key,
        label: sectionLabel(key),
        classId: sectionClasses[0]?.id || null,
        classCount: sectionClasses.length,
        active: key === section
      };
    }).filter(item => item.classId);

    // Fetch timetable slots for this class
    const slots = await queryAll(
      `SELECT ts.id, ts.day_of_week, ts.start_time, ts.end_time,
              s.id AS subject_id, s.name AS subject_name, s.code AS subject_code,
              t.id AS teacher_id, t.full_name AS teacher_name
       FROM timetable_slots ts
       JOIN subjects s ON ts.subject_id = s.id
       LEFT JOIN profiles t ON ts.teacher_id = t.id
       WHERE ts.class_id = $1
       ORDER BY ts.day_of_week ASC, ts.start_time ASC`,
      [classId]
    );

    // Each section has its own timetable shape (period count and times).
    const savedTimes = await queryAll(
      'SELECT DISTINCT start_time, end_time FROM timetable_slots WHERE class_id = $1 ORDER BY start_time',
      [classId]
    );
    const standardPeriods = periodsForTimetable(section, slots);
    for (const slot of slots) {
      slot.start_label = String(slot.start_time).substring(0, 5);
      slot.end_label = String(slot.end_time).substring(0, 5);
    }

    const days = [
      { id: 1, name: 'Monday' },
      { id: 2, name: 'Tuesday' },
      { id: 3, name: 'Wednesday' },
      { id: 4, name: 'Thursday' },
      { id: 5, name: 'Friday' }
    ];

    // Build grid: grid[day_of_week][period_index]
    // Also provide lookup for template
    const grid = {};
    for (const d of days) {
      grid[d.id] = {};
    }

    for (const s of slots) {
      // Find matching period by start_time
      const sTimeStr = String(s.start_time).substring(0, 5);
      grid[s.day_of_week][sTimeStr] = s;
    }

    // Available subjects and teachers for slot editor modal
    const subjects = await queryAll('SELECT id, name, code FROM subjects ORDER BY name ASC');
    const teachers = await queryAll("SELECT id, full_name FROM profiles WHERE role = 'teacher' AND status = 'active' ORDER BY full_name ASC");

    const canManage = MANAGE_ROLES.includes(req.session.user.role);

    res.render('timetable/view.njk', {
      title: `${classItem.name} - Timetable`,
      cls: classItem,
      classes: allClasses.filter(item => sectionOf(item) === section),
      sectionOptions,
      section: section,
      sectionLabel: sectionLabel(section),
      periods: standardPeriods,
      days,
      grid,
      subjects,
      teachers,
      canManage,
      flash_success: req.query.success || (req.query.saved ? 'Timetable updated successfully!' : null)
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /timetable/:classId - Create/update slots. HT, Developer, Director.
// ---------------------------------------------------------------------------
router.post('/:classId', requireAuth, requireRole(...MANAGE_ROLES), async (req, res, next) => {
  try {
    const classId = req.params.classId;
    const { action, slot_id, day_of_week, start_time, end_time, subject_id, teacher_id } = req.body;

    if (action === 'delete' && slot_id) {
      await query('DELETE FROM timetable_slots WHERE id = $1 AND class_id = $2', [slot_id, classId]);
      await logAudit(req.session.user.id, 'DELETE_TIMETABLE_SLOT', 'timetable_slots', slot_id, null, null);
      return res.redirect(`/timetable/${classId}?saved=1`);
    }

    const dayNumber = Number(day_of_week);
    const startMinutes = timeToMinutes(start_time);
    const endMinutes = timeToMinutes(end_time);
    if (!Number.isInteger(dayNumber) || dayNumber < 1 || dayNumber > 5
      || startMinutes === null || endMinutes === null || endMinutes <= startMinutes || !subject_id) {
      return res.redirect(`/timetable/${classId}?error=Missing+required+slot+fields`);
    }

    // Format start and end time to HH:MM:00
    const formatTime = (t) => (t.length === 5 ? `${t}:00` : t);
    const sTime = formatTime(start_time);
    const eTime = formatTime(end_time);

    const classClash = await queryOne(
      `SELECT id FROM timetable_slots
       WHERE class_id = $1 AND day_of_week = $2
         AND start_time < $4::time AND end_time > $3::time
         AND ($5::uuid IS NULL OR id <> $5)`,
      [classId, dayNumber, sTime, eTime, slot_id || null]
    );
    if (classClash) {
      return res.redirect(`/timetable/${classId}?error=${encodeURIComponent('Class clash: this lesson overlaps another lesson for the same class.')}`);
    }

    // Validate teacher clash: No teacher in two places at once
    if (teacher_id) {
      const clash = await queryOne(
        `SELECT ts.*, c.name as clash_class_name, s.name as clash_subject_name
         FROM timetable_slots ts
         JOIN classes c ON ts.class_id = c.id
         JOIN subjects s ON ts.subject_id = s.id
         WHERE ts.teacher_id = $1 AND ts.day_of_week = $2
           AND ts.start_time < $4::time AND ts.end_time > $3::time
           AND ($5::uuid IS NULL OR ts.id != $5)`,
        [teacher_id, dayNumber, sTime, eTime, slot_id || null]
      );
      if (clash) {
        return res.redirect(`/timetable/${classId}?error=${encodeURIComponent(`Teacher clash: Teacher is already scheduled in ${clash.clash_class_name} for ${clash.clash_subject_name} on Day ${day_of_week} at ${start_time}.`)}`);
      }
    }

    // Upsert or insert slot
    if (slot_id) {
      await query(
        `UPDATE timetable_slots
         SET subject_id = $1, teacher_id = $2, day_of_week = $3, start_time = $4, end_time = $5, updated_at = NOW()
         WHERE id = $6 AND class_id = $7`,
        [subject_id, teacher_id || null, dayNumber, sTime, eTime, slot_id, classId]
      );
      await logAudit(req.session.user.id, 'UPDATE_TIMETABLE_SLOT', 'timetable_slots', slot_id, null, {
        class_id: classId,
        subject_id,
        day_of_week,
        start_time: sTime
      });
    } else {
      // Check if slot already exists for day and start_time
      const existing = await queryOne(
        `SELECT id FROM timetable_slots WHERE class_id = $1 AND day_of_week = $2 AND start_time = $3`,
        [classId, dayNumber, sTime]
      );

      if (existing) {
        await query(
          `UPDATE timetable_slots
           SET subject_id = $1, teacher_id = $2, end_time = $3, updated_at = NOW()
           WHERE id = $4`,
          [subject_id, teacher_id || null, eTime, existing.id]
        );
      } else {
        const ins = await queryOne(
          `INSERT INTO timetable_slots (class_id, subject_id, teacher_id, day_of_week, start_time, end_time)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [classId, subject_id, teacher_id || null, dayNumber, sTime, eTime]
        );
        await logAudit(req.session.user.id, 'CREATE_TIMETABLE_SLOT', 'timetable_slots', ins.id, null, {
          class_id: classId,
          subject_id,
          day_of_week,
          start_time: sTime
        });
      }
    }

    res.redirect(`/timetable/${classId}?saved=1`);
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /timetable/:classId/generate - Auto-generate timetable using AI engine
// ---------------------------------------------------------------------------
router.post('/:classId/generate', requireAuth, requireRole(...MANAGE_ROLES), async (req, res, next) => {
  try {
    const classId = req.params.classId;
    const { generateDraftTimetable } = require('../lib/timetable_engine');

    const result = await generateDraftTimetable();
    if (!result.valid) {
      const clashMsg = result.errors.map(e => e.message).join('; ');
      return res.redirect(`/timetable/${classId}?error=${encodeURIComponent('Timetable validation failed: ' + clashMsg)}`);
    }

    const classSlots = result.slots.filter(s => s.class_id === classId);

    await transaction(async (client) => {
      await client.query('DELETE FROM timetable_slots WHERE class_id = $1', [classId]);
      for (const slot of classSlots) {
        await client.query(
          `INSERT INTO timetable_slots (class_id, subject_id, teacher_id, day_of_week, start_time, end_time)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [slot.class_id, slot.subject_id, slot.teacher_id, slot.day_of_week, slot.start_time, slot.end_time]
        );
      }
    });

    await logAudit(req.session.user.id, 'GENERATE_TIMETABLE', 'timetable_slots', classId, null, {
      slotCount: classSlots.length
    });

    res.redirect(`/timetable/${classId}?saved=1&success=` + encodeURIComponent('Timetable generated and validated successfully against all rules.'));
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /timetable/:classId/auto-generate - local, clash-free weekly grid
// ---------------------------------------------------------------------------
router.post('/:classId/auto-generate', requireAuth, requireRole(...MANAGE_ROLES), async (req, res, next) => {
  try {
    const classId = req.params.classId;
    const classItem = await queryOne(
      'SELECT id, name, grade, section FROM classes WHERE id = $1', [classId]
    );
    if (!classItem) {
      return res.status(404).render('error.njk', {
        title: 'Not Found', message: 'Class not found.', code: 404
      });
    }

    const section = sectionOf(classItem);
    const savedTimes = await queryAll(
      'SELECT DISTINCT start_time, end_time FROM timetable_slots WHERE class_id = $1 ORDER BY start_time',
      [classId]
    );
    const assignments = await queryAll(
      `SELECT cs.subject_id, cs.teacher_id, s.name AS subject_name, s.code AS subject_code
       FROM class_subjects cs
       JOIN subjects s ON s.id = cs.subject_id
       WHERE cs.class_id = $1
       ORDER BY s.name ASC`,
      [classId]
    );
    if (!assignments.length) {
      return res.redirect(`/timetable/${classId}?error=${encodeURIComponent('Assign subjects to this class before generating a timetable.')}`);
    }

    const requestedLessons = parseInt(req.body.lessons_per_week, 10);
    const result = generateSmartTimetable({
      classId,
      className: classItem.name,
      section,
      lessonsPerWeek: Number.isFinite(requestedLessons) && requestedLessons > 0 ? requestedLessons : undefined,
      periods: savedTimes.length ? periodsForTimetable(section, savedTimes) : periodsForSection(section),
      subjects: assignments.map(assignment => ({
        id: assignment.subject_id,
        name: assignment.subject_name || assignment.subject_code || 'Subject',
        teacher_id: assignment.teacher_id
      }))
    });

    // Re-check the proposed grid with the shared rule engine before saving.
    const validation = validateTimetable(result.slots, result.allocations, 3);
    if (!result.valid || !validation.valid) {
      const details = validation.errors.length ? validation.errors : result.errors;
      const clashMsg = details.map(error => error.message).join('; ');
      return res.redirect(`/timetable/${classId}?error=${encodeURIComponent('Timetable validation failed: ' + clashMsg)}`);
    }

    // A generated lesson must not double-book a teacher in another class.
    const teacherIds = [...new Set(result.slots.map(slot => slot.teacher_id).filter(Boolean))];
    if (teacherIds.length) {
      const elsewhere = await queryAll(
        `SELECT ts.teacher_id, ts.day_of_week, ts.start_time, ts.end_time
         FROM timetable_slots ts
         WHERE ts.class_id <> $1 AND ts.teacher_id = ANY($2::uuid[])`,
        [classId, teacherIds]
      );
      const hasTeacherOverlap = result.slots.some(slot => slot.teacher_id && elsewhere.some(row =>
        row.teacher_id === slot.teacher_id
        && Number(row.day_of_week) === Number(slot.day_of_week)
        && timeToMinutes(row.start_time) < timeToMinutes(slot.end_time)
        && timeToMinutes(row.end_time) > timeToMinutes(slot.start_time)
      ));
      if (hasTeacherOverlap) {
        return res.redirect(`/timetable/${classId}?error=${encodeURIComponent('Teacher clash: a generated lesson overlaps another class timetable.')}`);
      }
    }

    await transaction(async (client) => {
      await client.query('DELETE FROM timetable_slots WHERE class_id = $1', [classId]);
      for (const slot of result.slots) {
        await client.query(
          `INSERT INTO timetable_slots (class_id, subject_id, teacher_id, day_of_week, start_time, end_time)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [classId, slot.subject_id, slot.teacher_id || null,
            slot.day_of_week, slot.start_time, slot.end_time]
        );
      }
    });

    await logAudit(req.session.user.id, 'AUTO_GENERATE_TIMETABLE', 'timetable_slots', classId, null, {
      slotCount: result.slots.length,
      section
    });

    res.redirect(`/timetable/${classId}?saved=1&success=` + encodeURIComponent(
      `Timetable generated locally with ${result.slots.length} lessons and validated against all rules.`
    ));
  } catch (err) {
    next(err);
  }
});

module.exports = router;
