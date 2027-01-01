'use strict';

const express = require('express');
const { metric } = require('@vercel/functions');
const { query, queryAll, queryOne } = require('../db/connection');
const { requireAuth, requireRole } = require('../middleware/auth');
const {
  createRealtimeKitMeeting,
  createRealtimeKitParticipant,
  deactivateRealtimeKitMeeting
} = require('../lib/realtimekit');

const router = express.Router();
const TEACHING_ROLES = ['teacher', 'senior_teacher'];
const LEADERSHIP_ROLES = ['developer', 'director', 'head_teacher', 'deputy', 'senior_teacher'];
const HOST_ROLES = [...TEACHING_ROLES, ...LEADERSHIP_ROLES];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function liveClassroomFailureMessage() {
  return (!process.env.NODE_ENV || process.env.NODE_ENV === 'development') && !process.env.VERCEL
    ? 'Cloudflare RealtimeKit is not configured or is unavailable. Check the RealtimeKit settings in .env.local.'
    : 'The live classroom service is temporarily unavailable. Please try again later.';
}

function formatClassLabel(className, grade) {
  const normalizedName = String(className || '').trim();
  const nameGrade = normalizedName.match(/^grade\s*(\d+)(?!\d)/i)?.[1];
  return Number(nameGrade) === Number(grade)
    ? normalizedName
    : `Grade ${grade} · ${normalizedName}`;
}

async function getClassOptions(user) {
  const params = [];
  let scope = '';
  if (!LEADERSHIP_ROLES.includes(user.role)) {
    params.push(user.id);
    scope = 'WHERE assignment.teacher_id = $1 OR class.class_teacher_id = $1';
  }
  const options = await queryAll(
    `SELECT DISTINCT class.id AS class_id, class.name AS class_name, class.grade,
            subject.id AS subject_id, subject.name AS subject_name
     FROM class_subjects assignment
     JOIN classes class ON class.id = assignment.class_id
     JOIN subjects subject ON subject.id = assignment.subject_id
     ${scope}
     ORDER BY class.grade, class.name, subject.name`,
    params
  );
  return options.map((item) => ({
    ...item,
    class_label: formatClassLabel(item.class_name, item.grade)
  }));
}

async function getLiveClassrooms(user) {
  if (user.role === 'learner') {
    const meetings = await queryAll(
      `SELECT meeting.id, meeting.title, meeting.status, meeting.started_at,
              classroom.name AS class_name, classroom.grade, subject.name AS subject_name,
              meeting.teacher_name
       FROM live_classrooms meeting
       JOIN classes classroom ON classroom.id = meeting.class_id
       JOIN subjects subject ON subject.id = meeting.subject_id
       WHERE meeting.status = 'live'
         AND meeting.started_at > NOW() - INTERVAL '4 hours'
         AND classroom.id = (
           SELECT learner.class_id FROM learners learner
           WHERE learner.user_id = $1 AND learner.status = 'active'
         )
       ORDER BY meeting.started_at DESC`,
      [user.id]
    );
    return meetings.map((meeting) => ({
      ...meeting,
      class_label: formatClassLabel(meeting.class_name, meeting.grade)
    }));
  }

  const params = [];
  let scope = '';
  if (!LEADERSHIP_ROLES.includes(user.role)) {
    params.push(user.id);
    scope = `AND (
         meeting.teacher_id = $1
         OR EXISTS (
           SELECT 1 FROM class_subjects assignment
           JOIN classes assigned_class ON assigned_class.id = assignment.class_id
           WHERE assignment.class_id = meeting.class_id
             AND assignment.subject_id = meeting.subject_id
             AND (assignment.teacher_id = $1 OR assigned_class.class_teacher_id = $1)
         )
       )`;
  }
  const meetings = await queryAll(
    `SELECT meeting.id, meeting.title, meeting.status, meeting.started_at, meeting.ended_at,
            classroom.name AS class_name, classroom.grade, subject.name AS subject_name,
            meeting.teacher_name
     FROM live_classrooms meeting
     JOIN classes classroom ON classroom.id = meeting.class_id
     JOIN subjects subject ON subject.id = meeting.subject_id
     WHERE meeting.started_at > NOW() - INTERVAL '7 days' ${scope}
     ORDER BY (meeting.status = 'live') DESC, meeting.started_at DESC
     LIMIT 50`,
    params
  );
  return meetings.map((meeting) => ({
    ...meeting,
    class_label: formatClassLabel(meeting.class_name, meeting.grade)
  }));
}

async function renderLivePage(res, user, { errorMessage = '', status = 200 } = {}) {
  const canHost = HOST_ROLES.includes(user.role);
  const [classOptions, liveClassrooms] = await Promise.all([
    canHost ? getClassOptions(user) : Promise.resolve([]),
    getLiveClassrooms(user)
  ]);
  return res.status(status).render('learning/live.njk', {
    title: 'Live classes',
    canHost,
    classOptions,
    liveClassrooms,
    errorMessage
  });
}

async function getAuthorizedMeeting(id, user) {
  if (!UUID_PATTERN.test(id || '')) return null;
  const meeting = await queryOne(
    `SELECT meeting.id, meeting.provider_meeting_id, meeting.title, meeting.class_id, meeting.subject_id,
            meeting.teacher_id, meeting.status, meeting.teacher_name, classroom.name AS class_name, classroom.grade,
            subject.name AS subject_name
     FROM live_classrooms meeting
     JOIN classes classroom ON classroom.id = meeting.class_id
     JOIN subjects subject ON subject.id = meeting.subject_id
     WHERE meeting.id = $1`,
    [id]
  );
  if (!meeting) return null;

  if (user.role === 'learner') {
    const learner = await queryOne(
      `SELECT class_id FROM learners WHERE user_id = $1 AND status = 'active'`,
      [user.id]
    );
    return learner?.class_id === meeting.class_id ? meeting : null;
  }
  if (!HOST_ROLES.includes(user.role)) return null;
  if (LEADERSHIP_ROLES.includes(user.role) || meeting.teacher_id === user.id) return meeting;

  const assigned = await queryOne(
    `SELECT EXISTS (
       SELECT 1 FROM class_subjects assignment
       JOIN classes classroom ON classroom.id = assignment.class_id
       WHERE assignment.class_id = $1 AND assignment.subject_id = $2
         AND (assignment.teacher_id = $3 OR classroom.class_teacher_id = $3)
     ) AS allowed`,
    [meeting.class_id, meeting.subject_id, user.id]
  );
  return assigned?.allowed ? meeting : null;
}

function canEndMeeting(meeting, user) {
  return meeting.teacher_id === user.id || LEADERSHIP_ROLES.includes(user.role);
}

router.get('/', requireAuth, requireRole(...HOST_ROLES, 'learner'), async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  try {
    const response = await renderLivePage(res, req.session.user);
    outcome = 'success';
    return response;
  } catch (error) {
    return next(error);
  } finally {
    const role = req.session.user.role;
    metric('live_classrooms.listed', 1, { outcome, role });
    metric('live_classrooms.list_duration_ms', performance.now() - startedAt, { outcome, role });
  }
});

router.post('/', requireAuth, requireRole(...HOST_ROLES), async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  try {
    const title = String(req.body.title || '').trim().slice(0, 180);
    const classSubject = String(req.body.class_subject || '');
    const match = classSubject.match(/^([0-9a-f-]{36}):([0-9a-f-]{36})$/i);
    if (title.length < 3 || !match || !UUID_PATTERN.test(match[1]) || !UUID_PATTERN.test(match[2])) {
      return await renderLivePage(res, req.session.user, {
        errorMessage: 'Enter a lesson title and choose one of your assigned classes and subjects.',
        status: 400
      });
    }

    const [classId, subjectId] = match.slice(1);
    const assignment = await queryOne(
      `SELECT class.id
       FROM class_subjects assignment
       JOIN classes class ON class.id = assignment.class_id
       WHERE class.id = $1 AND assignment.subject_id = $2
         AND (
           $4::boolean
           OR assignment.teacher_id = $3
           OR class.class_teacher_id = $3
         )
       LIMIT 1`,
      [classId, subjectId, req.session.user.id, LEADERSHIP_ROLES.includes(req.session.user.role)]
    );
    if (!assignment) {
      return await renderLivePage(res, req.session.user, {
        errorMessage: 'That class and subject are not available for your account.',
        status: 403
      });
    }

    let providerMeetingId;
    try {
      providerMeetingId = await createRealtimeKitMeeting({ title });
    } catch (error) {
      console.error('Cloudflare RealtimeKit meeting creation failed:', error.message);
      return await renderLivePage(res, req.session.user, {
        errorMessage: liveClassroomFailureMessage(),
        status: 503
      });
    }

    let meeting;
    try {
      meeting = await queryOne(
        `INSERT INTO live_classrooms (provider_meeting_id, title, class_id, subject_id, teacher_id, teacher_name)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [providerMeetingId, title, classId, subjectId, req.session.user.id, req.session.user.full_name || 'Teacher']
      );
    } catch (error) {
      try {
        await deactivateRealtimeKitMeeting(providerMeetingId);
      } catch (cleanupError) {
        console.error('RealtimeKit meeting cleanup failed after database error:', cleanupError.message);
      }
      throw error;
    }

    outcome = 'success';
    return res.redirect(`/learning/live/${meeting.id}`);
  } catch (error) {
    return next(error);
  } finally {
    metric('live_classrooms.started', 1, { outcome, role: req.session.user.role });
    metric('live_classrooms.start_duration_ms', performance.now() - startedAt, { outcome });
  }
});

router.get('/:id', requireAuth, requireRole(...HOST_ROLES, 'learner'), async (req, res, next) => {
  try {
    const meeting = await getAuthorizedMeeting(req.params.id, req.session.user);
    if (!meeting) return res.sendStatus(404);
    const isHost = canEndMeeting(meeting, req.session.user);
    return res.render('learning/live-room.njk', {
      title: meeting.title,
      meeting,
      isHost,
      isLive: meeting.status === 'live'
    });
  } catch (error) {
    return next(error);
  }
});

router.post('/:id/token', requireAuth, requireRole(...HOST_ROLES, 'learner'), async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  const role = req.session.user.role;
  try {
    const meeting = await getAuthorizedMeeting(req.params.id, req.session.user);
    if (!meeting) return res.status(404).json({ error: 'This live class is not available to your account.' });
    if (meeting.status !== 'live') return res.status(409).json({ error: 'This live class has ended.' });

    let token;
    try {
      token = await createRealtimeKitParticipant({
        meetingId: meeting.provider_meeting_id,
        role: role === 'learner' ? 'learner' : 'teacher',
        name: req.session.user.full_name || 'School participant'
      });
    } catch (error) {
      console.error('Cloudflare RealtimeKit participant creation failed:', error.message);
      return res.status(503).json({ error: liveClassroomFailureMessage() });
    }

    outcome = 'success';
    return res.json({ token });
  } catch (error) {
    return next(error);
  } finally {
    metric('live_classrooms.token_issued', 1, { outcome, role });
    metric('live_classrooms.token_duration_ms', performance.now() - startedAt, { outcome, role });
  }
});

router.post('/:id/end', requireAuth, requireRole(...HOST_ROLES), async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  const role = req.session.user.role;
  try {
    const meeting = await getAuthorizedMeeting(req.params.id, req.session.user);
    if (!meeting) return res.sendStatus(404);
    if (!canEndMeeting(meeting, req.session.user)) return res.sendStatus(403);
    if (meeting.status !== 'live') {
      return req.accepts('json')
        ? res.status(409).json({ error: 'This live class has already ended.' })
        : res.redirect('/learning/live');
    }

    try {
      await deactivateRealtimeKitMeeting(meeting.provider_meeting_id);
    } catch (error) {
      console.error('Cloudflare RealtimeKit meeting deactivation failed:', error.message);
      return req.accepts('json')
        ? res.status(503).json({ error: liveClassroomFailureMessage() })
        : await renderLivePage(res, req.session.user, { errorMessage: liveClassroomFailureMessage(), status: 503 });
    }
    await query(
      `UPDATE live_classrooms SET status = 'ended', ended_at = NOW()
       WHERE id = $1 AND status = 'live'`,
      [meeting.id]
    );
    outcome = 'success';
    return req.accepts('json')
      ? res.json({ ended: true })
      : res.redirect('/learning/live');
  } catch (error) {
    return next(error);
  } finally {
    metric('live_classrooms.ended', 1, { outcome, role });
    metric('live_classrooms.end_duration_ms', performance.now() - startedAt, { outcome, role });
  }
});

module.exports = router;
