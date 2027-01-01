'use strict';

const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll, transaction, authQuery } = require('../db/connection');
const { requireAuth, logAudit } = require('../middleware/auth');
const { notifyUsers } = require('../lib/notifications');
const { guardWizardSubmission, wizardStepResponse } = require('../lib/wizard-progress');

const DIARY_STAFF_ROLES = ['teacher', 'senior_teacher', 'deputy', 'head_teacher', 'director'];
const ALL_DIARY_ROLES = [...DIARY_STAFF_ROLES, 'parent'];

/** Middleware: ensure user role has diary access */
function requireDiaryAccess(req, res, next) {
  if (!req.session?.user) return res.redirect('/login');
  if (!ALL_DIARY_ROLES.includes(req.session.user.role)) {
    return res.status(403).render('error.njk', {
      title: 'Access Denied',
      message: 'You do not have access to the teacher-to-parent diary.',
      code: 403
    });
  }
  next();
}

/** Middleware: ensure user is a diary sender (staff) */
function requireDiarySender(req, res, next) {
  if (!req.session?.user) return res.redirect('/login');
  if (!DIARY_STAFF_ROLES.includes(req.session.user.role)) {
    return res.status(403).render('error.njk', {
      title: 'Access Denied',
      message: 'Only teaching staff, administration, and the Director can send diary messages.',
      code: 403
    });
  }
  next();
}

/** Get sender rate limits: max 10 total / day, max 3 grade-wide / day */
async function getSenderLimits(userId) {
  const stats = await queryOne(
    `SELECT
       COUNT(*) AS total_today,
       COUNT(CASE WHEN grade_wide_class_id IS NOT NULL THEN 1 END) AS gradewide_today
     FROM diary_messages
     WHERE sender_id = $1 AND sent_at >= CURRENT_DATE`,
    [userId]
  );
  const totalToday = parseInt(stats?.total_today || 0, 10);
  const gradewideToday = parseInt(stats?.gradewide_today || 0, 10);
  return {
    totalRemaining: Math.max(0, 10 - totalToday),
    gradewideRemaining: Math.max(0, 3 - gradewideToday),
    totalToday,
    gradewideToday
  };
}

/** Format learner names cleanly for guardian message (e.g. "Brian Ouma and Kevin Otieno") */
function formatLearnerNames(names) {
  const uniq = Array.from(new Set(names));
  if (uniq.length === 0) return 'Learner';
  if (uniq.length === 1) return uniq[0];
  if (uniq.length === 2) return `${uniq[0]} and ${uniq[1]}`;
  return `${uniq.slice(0, -1).join(', ')}, and ${uniq[uniq.length - 1]}`;
}

// ============================================================
// GET /diary — Inbox / Sent List
// ============================================================
router.get('/', requireAuth, requireDiaryAccess, async (req, res, next) => {
  try {
    const user = req.session.user;
    const isStaff = DIARY_STAFF_ROLES.includes(user.role);
    const isParent = user.role === 'parent';

    let messages = [];
    let limits = null;
    const canViewRecords = ['director', 'head_teacher'].includes(user.role);
    const recordsSearch = String(req.query.records_q || '').trim();
    let recordMessages = [];

    if (isStaff) {
      limits = await getSenderLimits(user.id);
    const isSeniorAdmin = ['director', 'head_teacher', 'deputy', 'senior_teacher'].includes(user.role);

      if (isSeniorAdmin) {
        // HT, Director, Deputy see all messages
        messages = await queryAll(
          `SELECT dm.*, p.full_name AS sender_name, p.role AS sender_role,
                  c.name AS class_name,
                  (SELECT COUNT(*) FROM diary_recipients dr WHERE dr.message_id = dm.id) AS recipient_count,
                  (SELECT COUNT(*) FROM diary_replies rp WHERE rp.message_id = dm.id) AS reply_count
           FROM diary_messages dm
           JOIN profiles p ON p.id = dm.sender_id
           LEFT JOIN classes c ON c.id = dm.grade_wide_class_id
           ORDER BY dm.sent_at DESC`
        );
      } else {
        // Teacher / Senior Teacher see only messages they sent
        messages = await queryAll(
          `SELECT dm.*, p.full_name AS sender_name, p.role AS sender_role,
                  c.name AS class_name,
                  (SELECT COUNT(*) FROM diary_recipients dr WHERE dr.message_id = dm.id) AS recipient_count,
                  (SELECT COUNT(*) FROM diary_replies rp WHERE rp.message_id = dm.id) AS reply_count
           FROM diary_messages dm
           JOIN profiles p ON p.id = dm.sender_id
           LEFT JOIN classes c ON c.id = dm.grade_wide_class_id
           WHERE dm.sender_id = $1
           ORDER BY dm.sent_at DESC`,
          [user.id]
        );
      }
    } else if (isParent) {
      // Parent sees messages addressed to their guardian record
      messages = await queryAll(
        `SELECT dm.*, p.full_name AS sender_name, p.role AS sender_role,
                dr.learner_names, dr.read_at,
                (SELECT COUNT(*) FROM diary_replies rp WHERE rp.message_id = dm.id) AS reply_count
         FROM diary_recipients dr
         JOIN diary_messages dm ON dm.id = dr.message_id
         JOIN profiles p ON p.id = dm.sender_id
         JOIN guardians g ON g.id = dr.guardian_id
         WHERE g.user_id = $1
         ORDER BY dm.sent_at DESC`,
        [user.id]
      );
    }

    if (canViewRecords) {
      const recordParams = [];
      let recordWhere = '';
      if (recordsSearch.length >= 2) {
        recordParams.push(`%${recordsSearch}%`);
        recordWhere = `WHERE dm.subject ILIKE $1 OR dm.body ILIKE $1
                       OR p.full_name ILIKE $1 OR c.name ILIKE $1`;
      }
      recordMessages = await queryAll(
        `SELECT dm.*, p.full_name AS sender_name, p.role AS sender_role,
                c.name AS class_name,
                (SELECT STRING_AGG(dr.learner_names, ', ')
                 FROM diary_recipients dr WHERE dr.message_id = dm.id) AS learners,
                (SELECT COUNT(*) FROM diary_recipients dr WHERE dr.message_id = dm.id) AS recipient_count,
                (SELECT COUNT(*) FROM diary_replies rp WHERE rp.message_id = dm.id) AS reply_count
         FROM diary_messages dm
         JOIN profiles p ON p.id = dm.sender_id
         LEFT JOIN classes c ON c.id = dm.grade_wide_class_id
         ${recordWhere}
         ORDER BY dm.sent_at DESC
         LIMIT 200`,
        recordParams
      );
    }

    res.render('diary/index.njk', {
      title: 'Teacher-to-Parent Diary',
      messages,
      isStaff,
      isParent,
      canViewRecords,
      recordMessages,
      recordsSearch,
      limits,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) { next(err); }
});

// ============================================================
// GET /diary/records — whole-school diary record (Director and Head Teacher only).
// Registered before /:id so "records" is never parsed as a message UUID.
// ============================================================
router.get('/records', requireAuth, requireDiaryAccess, async (req, res, next) => {
  try {
    const user = req.session.user;
    if (!['director', 'head_teacher'].includes(user.role)) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied', code: 403,
        message: 'Only the Director and Head Teacher can view the whole-school diary record.'
      });
    }
    const q = String(req.query.q || '').trim();
    const query = q.length >= 2 ? `?records_q=${encodeURIComponent(q)}` : '';
    res.redirect(`/diary${query}#records`);
  } catch (err) { next(err); }
});

// ============================================================
// GET /diary/compose — Compose Form
// ============================================================
// ============================================================
// GET/POST /diary/compose — Learner search instead of a full roster
// ============================================================
async function composeHandler(req, res, next) {
  try {
    const user = req.session.user;
    const limits = await getSenderLimits(user.id);

    const isSeniorAdmin = ['director', 'head_teacher', 'deputy', 'senior_teacher'].includes(user.role);
    // A teacher only works within their own school section (eye/lower/upper/jss).
    // profiles.section is copied onto the session at login; classes.section is
    // the matching ownership column. Admins without a section still see all.
    // Includes class teachers who have no subject allocation row.
    const classes = await queryAll(
      `SELECT DISTINCT c.id, c.name, c.grade, c.section
       FROM classes c
       LEFT JOIN class_subjects cs ON cs.class_id = c.id
       WHERE ($3::boolean = TRUE OR cs.teacher_id = $1 OR c.class_teacher_id = $1)
         AND ($2::text IS NULL OR COALESCE(c.section,
               CASE WHEN c.grade = 0 THEN 'eye'
                    WHEN c.grade BETWEEN 1 AND 3 THEN 'lower'
                    WHEN c.grade BETWEEN 4 AND 6 THEN 'upper'
                    WHEN c.grade BETWEEN 7 AND 9 THEN 'jss' END) = $2)
       ORDER BY c.grade ASC, c.name ASC`,
      [user.id, user.section || null, isSeniorAdmin]
    );

    const values = req.method === 'POST' ? req.body : req.query;
    const asArray = value => !value ? [] : Array.isArray(value) ? value : [value];
    let selected = asArray(values.learner_ids).filter(Boolean);
    if (req.method === 'POST' && req.body.add_learner) {
      const allowed = classes.map(c => c.id);
      const candidate = await queryOne(
        `SELECT id FROM learners WHERE id=$1 AND status='active' AND class_id = ANY($2::uuid[])`,
        [req.body.add_learner, allowed]
      );
      if (candidate && !selected.includes(candidate.id)) selected.push(candidate.id);
    }
    if (req.method === 'POST' && req.body.remove_learner) {
      selected = selected.filter(id => id !== req.body.remove_learner);
    }

    // Search only after 2 characters; at most 10 matches; never load the full roster.
    const q = String(values.q || '').trim();
    let results = [];
    let searchError = null;
    if (q.length >= 2 && classes.length > 0) {
      const pattern = `%${q}%`;
      results = await queryAll(
        `SELECT l.id, l.full_name, l.admission_no, c.name AS class_name, c.grade
         FROM learners l JOIN classes c ON c.id = l.class_id
         WHERE l.status='active' AND l.class_id = ANY($1::uuid[])
           AND (l.full_name ILIKE $2 OR l.admission_no ILIKE $2 OR c.name ILIKE $2)
         ORDER BY c.name ASC, l.full_name ASC
         LIMIT 10`,
        [classes.map(c => c.id), pattern]
      );
    } else if (q.length === 1) {
      searchError = 'Type at least 2 characters to search.';
    }

    // Resolve selected learner details for removable chips.
    const chips = selected.length
      ? await queryAll(
          `SELECT l.id, l.full_name, l.admission_no, c.name AS class_name
           FROM learners l JOIN classes c ON c.id=l.class_id
           WHERE l.id = ANY($1::uuid[])`,
          [selected]
        )
      : [];

    res.render('diary/compose.njk', {
      title: 'Compose Diary Message',
      classes,
      results,
      chips,
      selected,
      q,
      searchError,
      limits,
      draft: {
        grade_id: values.grade_id || '',
        subject: values.subject || '',
        body: values.body || '',
        allow_replies: values.allow_replies !== 'false'
      },
      flash_error: req.query.error || null
    });
  } catch (err) { next(err); }
}

router.get('/compose', requireAuth, requireDiarySender, composeHandler);
router.post('/compose', requireAuth, requireDiarySender, composeHandler);

router.post('/compose/validate-step', requireAuth, requireDiarySender, async (req, res, next) => {
  try {
    const step = String(req.body._wizard_step || '');
    if (step === '1') {
      const selected = Array.isArray(req.body.learner_ids) ? req.body.learner_ids.filter(Boolean) : (req.body.learner_ids ? [req.body.learner_ids] : []);
      const gradeId = String(req.body.grade_id || '');
      if (gradeId) {
        const targetClass = await queryOne('SELECT id FROM classes WHERE id=$1', [gradeId]);
        if (!targetClass) return res.status(400).json({ ok: false, message: 'Choose an available class.' });
        if (['teacher', 'senior_teacher'].includes(req.session.user.role)) {
          const teaches = await queryOne('SELECT 1 FROM class_subjects WHERE teacher_id=$1 AND class_id=$2 LIMIT 1', [req.session.user.id, gradeId]);
          if (!teaches) return res.status(403).json({ ok: false, message: 'You cannot message a class you do not teach.' });
        }
      }
      if (!gradeId && !selected.length) return res.status(400).json({ ok: false, message: 'Choose a grade or add at least one learner.' });
      if (selected.length) {
        const valid = await queryOne('SELECT COUNT(*)::int AS count FROM learners WHERE id=ANY($1::uuid[]) AND status=\'active\'', [selected]);
        if (Number(valid?.count || 0) !== new Set(selected).size) return res.status(400).json({ ok: false, message: 'One or more selected learners are no longer active.' });
        if (['teacher', 'senior_teacher'].includes(req.session.user.role)) {
          const unauthorized = await queryOne(`SELECT 1 FROM learners l WHERE l.id=ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM class_subjects cs WHERE cs.class_id=l.class_id AND cs.teacher_id=$2) LIMIT 1`, [selected, req.session.user.id]);
          if (unauthorized) return res.status(403).json({ ok: false, message: 'You cannot message a learner from a class you do not teach.' });
        }
      }
      return wizardStepResponse(req, res, 'diary-compose', 1, 3);
    }
    if (step === '2') {
      const subject = String(req.body.subject || '').trim();
      const body = String(req.body.body || '').trim();
      if (!subject || subject.length > 160) return res.status(400).json({ ok: false, message: 'Enter a subject between 1 and 160 characters.' });
      if (!body || body.length > 10000) return res.status(400).json({ ok: false, message: 'Enter a message between 1 and 10,000 characters.' });
      return wizardStepResponse(req, res, 'diary-compose', 2, 3);
    }
    return res.status(400).json({ ok: false, message: 'This diary message step is invalid.' });
  } catch (error) { return next(error); }
});

// ============================================================
// POST /diary/preview — Calculate Targeting & Preview
// ============================================================
router.post('/preview', requireAuth, requireDiarySender, async (req, res, next) => {
  try {
    const blocked = guardWizardSubmission(req, res, 'diary-compose', 3, '/diary/compose?error=' + encodeURIComponent('Complete the audience and message steps before previewing.'), 'redirect');
    if (blocked) return blocked;
    const user = req.session.user;
    const { grade_id, learner_ids, subject, body, allow_replies } = req.body;

    if (!subject || !subject.trim() || !body || !body.trim()) {
      return res.redirect('/diary/compose?error=' + encodeURIComponent('Subject and message body are required.'));
    }

    let selectedLearnerIds = [];
    if (Array.isArray(learner_ids)) {
      selectedLearnerIds = learner_ids.filter(Boolean);
    } else if (learner_ids) {
      selectedLearnerIds = [learner_ids];
    }

    let targetClass = null;
    if (grade_id) {
      targetClass = await queryOne(`SELECT id, name, grade FROM classes WHERE id = $1`, [grade_id]);
      if (targetClass) {
        // Teacher verification: teacher must teach this class
        if (['teacher', 'senior_teacher'].includes(user.role)) {
          const teaches = await queryOne(
            `SELECT 1 FROM class_subjects WHERE teacher_id = $1 AND class_id = $2 LIMIT 1`,
            [user.id, grade_id]
          );
          if (!teaches) {
            return res.status(403).render('error.njk', {
              title: 'Access Denied',
              message: 'You cannot target a class that you do not teach.',
              code: 403
            });
          }
        }
        // ONLY expand whole class if no specific learners were selected
        if (selectedLearnerIds.length === 0) {
          const classLearners = await queryAll(
            `SELECT id FROM learners WHERE class_id = $1 AND status = 'active'`,
            [grade_id]
          );
          selectedLearnerIds = classLearners.map(l => l.id);
        }
      }
    }

    if (selectedLearnerIds.length === 0) {
      return res.redirect('/diary/compose?error=' + encodeURIComponent('Please select at least one class or learner.'));
    }

    // Verify teacher teaches all directly selected learners
    if (['teacher', 'senior_teacher'].includes(user.role)) {
      const unauthorized = await queryOne(
        `SELECT l.full_name
         FROM learners l
         WHERE l.id = ANY($1::uuid[])
           AND NOT EXISTS (
             SELECT 1 FROM class_subjects cs
             WHERE cs.class_id = l.class_id AND cs.teacher_id = $2
           )
         LIMIT 1`,
        [selectedLearnerIds, user.id]
      );
      if (unauthorized) {
        return res.status(403).render('error.njk', {
          title: 'Access Denied',
          message: `You cannot target learner ${unauthorized.full_name} from a class you do not teach.`,
          code: 403
        });
      }
    }

    // Resolve guardians and skipped learners
    const learnersWithGuardians = await queryAll(
      `SELECT l.id AS learner_id, l.full_name AS learner_name,
              g.id AS guardian_id, p.full_name AS guardian_name, p.phone AS guardian_phone
       FROM learners l
       LEFT JOIN learner_guardians lg ON lg.learner_id = l.id
       LEFT JOIN guardians g ON g.id = lg.guardian_id
       LEFT JOIN profiles p ON p.id = g.user_id
       WHERE l.id = ANY($1::uuid[])`,
      [selectedLearnerIds]
    );

    // Group by guardian
    const guardianMap = new Map();
    const skippedMap = new Map();

    for (const row of learnersWithGuardians) {
      if (row.guardian_id) {
        if (!guardianMap.has(row.guardian_id)) {
          guardianMap.set(row.guardian_id, {
            guardian_id: row.guardian_id,
            guardian_name: row.guardian_name || 'Guardian',
            guardian_phone: row.guardian_phone || '',
            learner_names: []
          });
        }
        guardianMap.get(row.guardian_id).learner_names.push(row.learner_name);
      } else {
        skippedMap.set(row.learner_id, {
          learner_id: row.learner_id,
          learner_name: row.learner_name,
          reason: 'No linked guardian on record'
        });
      }
    }

    const recipients = Array.from(guardianMap.values()).map(g => ({
      ...g,
      learner_names_str: formatLearnerNames(g.learner_names)
    }));
    const skipped = Array.from(skippedMap.values());
    const limits = await getSenderLimits(user.id);

    res.render('diary/preview.njk', {
      title: 'Confirm Diary Message Send',
      subject: subject.trim(),
      body: body.trim(),
      allow_replies: allow_replies === 'true' || allow_replies === true,
      grade_id: grade_id || null,
      targetClass,
      selectedLearnerIds,
      recipients,
      skipped,
      learnerCount: selectedLearnerIds.length,
      guardianCount: recipients.length,
      skippedCount: skipped.length,
      limits
    });
  } catch (err) { next(err); }
});

// ============================================================
// POST /diary/send — Final Send
// ============================================================
router.post('/send', requireAuth, requireDiarySender, async (req, res, next) => {
  try {
    const user = req.session.user;
    const { grade_id, learner_ids, subject, body, allow_replies, confirm_grade_wide } = req.body;

    if (!subject || !subject.trim() || !body || !body.trim()) {
      return res.redirect('/diary/compose?error=' + encodeURIComponent('Subject and body are required.'));
    }

    // Rate limits check
    const limits = await getSenderLimits(user.id);
    if (limits.totalRemaining <= 0) {
      return res.redirect('/diary?error=' + encodeURIComponent('Daily limit reached: Maximum 10 messages per day.'));
    }

    let selectedLearnerIds = [];
    if (Array.isArray(learner_ids)) {
      selectedLearnerIds = learner_ids.filter(Boolean);
    } else if (learner_ids) {
      selectedLearnerIds = typeof learner_ids === 'string' && learner_ids.includes(',')
        ? learner_ids.split(',').map(s => s.trim()).filter(Boolean)
        : [learner_ids];
    }

    const hasSpecificLearners = selectedLearnerIds.length > 0;
    const isGradeWide = Boolean(grade_id) && !hasSpecificLearners;

    if (isGradeWide && limits.gradewideRemaining <= 0) {
      return res.redirect('/diary?error=' + encodeURIComponent('Daily limit reached: Maximum 3 grade-wide messages per day.'));
    }

    // Grade-wide sends need confirmation
    if (isGradeWide && confirm_grade_wide !== 'true') {
      return res.redirect('/diary/compose?error=' + encodeURIComponent('Grade-wide sends require confirmation.'));
    }

    if (grade_id && !hasSpecificLearners) {
      // Teacher check
      if (['teacher', 'senior_teacher'].includes(user.role)) {
        const teaches = await queryOne(
          `SELECT 1 FROM class_subjects WHERE teacher_id = $1 AND class_id = $2 LIMIT 1`,
          [user.id, grade_id]
        );
        if (!teaches) {
          return res.status(403).render('error.njk', {
            title: 'Access Denied',
            message: 'You cannot target a class that you do not teach.',
            code: 403
          });
        }
      }
      const classLearners = await queryAll(
        `SELECT id FROM learners WHERE class_id = $1 AND status = 'active'`,
        [grade_id]
      );
      selectedLearnerIds = classLearners.map(l => l.id);
    }

    if (selectedLearnerIds.length === 0) {
      return res.redirect('/diary/compose?error=' + encodeURIComponent('No learners selected.'));
    }

    // Resolve guardians & skipped
    const learnersWithGuardians = await queryAll(
      `SELECT l.id AS learner_id, l.full_name AS learner_name,
              g.id AS guardian_id
       FROM learners l
       LEFT JOIN learner_guardians lg ON lg.learner_id = l.id
       LEFT JOIN guardians g ON g.id = lg.guardian_id
       WHERE l.id = ANY($1::uuid[])`,
      [selectedLearnerIds]
    );

    const guardianMap = new Map();
    const skippedMap = new Map();

    for (const row of learnersWithGuardians) {
      if (row.guardian_id) {
        if (!guardianMap.has(row.guardian_id)) {
          guardianMap.set(row.guardian_id, {
            guardian_id: row.guardian_id,
            learner_names: []
          });
        }
        guardianMap.get(row.guardian_id).learner_names.push(row.learner_name);
      } else {
        skippedMap.set(row.learner_id, 'No linked guardian on record');
      }
    }

    let messageId;

    await transaction(async (client) => {
      // 1. Insert diary message
      const msgRes = await client.query(
        `INSERT INTO diary_messages (sender_id, subject, body, allow_replies, grade_wide_class_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [user.id, subject.trim(), body.trim(), allow_replies === 'true' || allow_replies === true, isGradeWide ? grade_id : null]
      );
      messageId = msgRes.rows[0].id;

      // 2. Insert message learners
      for (const learnerId of selectedLearnerIds) {
        await client.query(
          `INSERT INTO diary_message_learners (message_id, learner_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [messageId, learnerId]
        );
      }

      // 3. Insert deduplicated recipients with child name(s)
      for (const [guardianId, data] of guardianMap.entries()) {
        const namesStr = formatLearnerNames(data.learner_names);
        await client.query(
          `INSERT INTO diary_recipients (message_id, guardian_id, learner_names)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [messageId, guardianId, namesStr]
        );
      }

      // 4. Record skipped learners
      for (const [learnerId, reason] of skippedMap.entries()) {
        await client.query(
          `INSERT INTO diary_skipped (message_id, learner_id, reason)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [messageId, learnerId, reason]
        );
      }
    });

    const guardianUsers = await authQuery(
      `SELECT DISTINCT user_id FROM guardians WHERE id = ANY($1::uuid[]) AND user_id IS NOT NULL`,
      [[...guardianMap.keys()]]
    );
    await notifyUsers(guardianUsers.rows.map(g => g.user_id), 'diary',
      `New diary message: ${subject.trim()}`);

    await logAudit(user.id, 'SEND_DIARY_MESSAGE', 'diary_messages', messageId, null, {
      subject: subject.trim(),
      recipientsCount: guardianMap.size,
      skippedCount: skippedMap.size,
      isGradeWide
    });

    res.redirect(`/diary/${messageId}?success=` + encodeURIComponent(`Message sent to ${guardianMap.size} guardian(s).`));
  } catch (err) { next(err); }
});

// ============================================================
// GET /diary/:id — Thread View
// ============================================================
router.get('/:id', requireAuth, requireDiaryAccess, async (req, res, next) => {
  try {
    const { id } = req.params;
    const user = req.session.user;

    const message = await queryOne(
      `SELECT dm.*, p.full_name AS sender_name, p.role AS sender_role,
              c.name AS class_name
       FROM diary_messages dm
       JOIN profiles p ON p.id = dm.sender_id
       LEFT JOIN classes c ON c.id = dm.grade_wide_class_id
       WHERE dm.id = $1`,
      [id]
    );

    if (!message) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Diary message not found.', code: 404 });
    }

      const isSeniorAdmin = ['director', 'head_teacher', 'deputy', 'senior_teacher'].includes(user.role);
    const isSender = message.sender_id === user.id;
    let isRecipient = false;
    let recipientRecord = null;

    if (user.role === 'parent') {
      recipientRecord = await queryOne(
        `SELECT dr.* FROM diary_recipients dr
         JOIN guardians g ON g.id = dr.guardian_id
         WHERE dr.message_id = $1 AND g.user_id = $2`,
        [id, user.id]
      );
      isRecipient = Boolean(recipientRecord);

      if (!isRecipient && !isSeniorAdmin && !isSender) {
        return res.status(403).render('error.njk', {
          title: 'Access Denied',
          message: 'You are not authorized to view this diary message.',
          code: 403
        });
      }

      // Mark as read
      if (isRecipient && !recipientRecord.read_at) {
        await query(`UPDATE diary_recipients SET read_at = NOW() WHERE id = $1`, [recipientRecord.id]);
      }
    } else if (!isSeniorAdmin && !isSender) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied',
        message: 'You can only view diary messages you sent.',
        code: 403
      });
    }

    // Replies list
    const replies = await queryAll(
      `SELECT dr.*, p.full_name AS replier_name, p.role AS replier_role
       FROM diary_replies dr
       JOIN profiles p ON p.id = dr.parent_id
       WHERE dr.message_id = $1
       ORDER BY dr.sent_at ASC`,
      [id]
    );

    // Recipients list (for staff view)
    let recipients = [];
    let skipped = [];
    if (DIARY_STAFF_ROLES.includes(user.role)) {
      recipients = await queryAll(
        `SELECT dr.*, p.full_name AS guardian_name, p.phone AS guardian_phone
         FROM diary_recipients dr
         JOIN guardians g ON g.id = dr.guardian_id
         JOIN profiles p ON p.id = g.user_id
         WHERE dr.message_id = $1
         ORDER BY p.full_name ASC`,
        [id]
      );
      skipped = await queryAll(
        `SELECT ds.*, l.full_name AS learner_name, l.admission_no
         FROM diary_skipped ds
         JOIN learners l ON l.id = ds.learner_id
         WHERE ds.message_id = $1
         ORDER BY l.full_name ASC`,
        [id]
      );
    }

    const canReply = message.allow_replies && (
      user.role === 'parent' || ['director', 'head_teacher'].includes(user.role)
    );

    res.render('diary/thread.njk', {
      title: `Diary: ${message.subject}`,
      message,
      recipientRecord,
      replies,
      recipients,
      skipped,
      canReply,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) { next(err); }
});

// ============================================================
// POST /diary/:id/reply — Send Thread Reply
// ============================================================
router.post('/:id/reply', requireAuth, requireDiaryAccess, async (req, res, next) => {
  try {
    const { id } = req.params;
    const user = req.session.user;
    const { body } = req.body;

    if (!body || !body.trim()) {
      return res.redirect(`/diary/${id}?error=` + encodeURIComponent('Reply text is required.'));
    }

    // Deputy-equivalent leadership roles may compose and read, but not reply.
    if (['deputy', 'senior_teacher'].includes(user.role)) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied',
        message: 'The Deputy Head Teacher or Senior Teacher cannot reply to diary messages.',
        code: 403
      });
    }

    // Check message existence and reply permission
    const message = await queryOne(`SELECT * FROM diary_messages WHERE id = $1`, [id]);
    if (!message) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Message not found.', code: 404 });
    }

    if (!message.allow_replies) {
      return res.redirect(`/diary/${id}?error=` + encodeURIComponent('Replies are disabled for this message.'));
    }

    // Permissions check: parent must be a recipient; teacher must be sender; HT/director allowed
    if (user.role === 'parent') {
      const isRecipient = await queryOne(
        `SELECT 1 FROM diary_recipients dr
         JOIN guardians g ON g.id = dr.guardian_id
         WHERE dr.message_id = $1 AND g.user_id = $2 LIMIT 1`,
        [id, user.id]
      );
      if (!isRecipient) {
        return res.status(403).render('error.njk', {
          title: 'Access Denied',
          message: 'You can only reply to messages addressed to you.',
          code: 403
        });
      }
    } else if (!['director', 'head_teacher'].includes(user.role) && message.sender_id !== user.id) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied',
        message: 'You cannot reply to this thread.',
        code: 403
      });
    }

    const reply = await queryOne(
      `INSERT INTO diary_replies (message_id, parent_id, body)
       VALUES ($1, $2, $3) RETURNING id`,
      [id, user.id, body.trim()]
    );

    await logAudit(user.id, 'REPLY_DIARY_MESSAGE', 'diary_replies', reply.id, null, { message_id: id });
    res.redirect(`/diary/${id}?success=` + encodeURIComponent('Reply sent.'));
  } catch (err) { next(err); }
});

module.exports = router;
