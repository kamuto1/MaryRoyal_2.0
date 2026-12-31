const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll, transaction } = require('../db/connection');
const { requireAuth, requireRole, logAudit, validateRequired } = require('../middleware/auth');
const { createNotification, notifyRoles } = require('../lib/notifications');
const { guardWizardSubmission, wizardStepResponse } = require('../lib/wizard-progress');

// Can approve/decline leave
function canDecideLeave(role) {
  return ['director', 'head_teacher', 'developer'].includes(role);
}

// ---------------------------------------------------------------------------
// GET /leave - List user's leave requests (staff) or all requests (director/HT/dev)
// ---------------------------------------------------------------------------
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const user = req.session.user;
    const isManager = canDecideLeave(user.role);

    let requests;
    let pendingCount = 0;

    if (isManager) {
      // Directors and Head Teachers see all staff requests
      requests = await queryAll(
        `SELECT lr.*, p.full_name AS staff_name, p.role AS staff_role,
                ld.decision, ld.reason AS decision_reason, ld.decided_at,
                dec_p.full_name AS decided_by_name
         FROM leave_requests lr
         JOIN profiles p ON lr.staff_id = p.id
         LEFT JOIN leave_decisions ld ON ld.request_id = lr.id
         LEFT JOIN profiles dec_p ON ld.decided_by = dec_p.id
         ORDER BY (CASE WHEN lr.status = 'pending' THEN 0 ELSE 1 END), lr.created_at DESC`
      );

      const countRes = await queryOne(
        `SELECT COUNT(*) AS pending FROM leave_requests WHERE status = 'pending'`
      );
      pendingCount = parseInt(countRes.pending || 0, 10);
    } else {
      // Teachers and other staff see only their own requests
      requests = await queryAll(
        `SELECT lr.*, p.full_name AS staff_name, p.role AS staff_role,
                ld.decision, ld.reason AS decision_reason, ld.decided_at,
                dec_p.full_name AS decided_by_name
         FROM leave_requests lr
         JOIN profiles p ON lr.staff_id = p.id
         LEFT JOIN leave_decisions ld ON ld.request_id = lr.id
         LEFT JOIN profiles dec_p ON ld.decided_by = dec_p.id
         WHERE lr.staff_id = $1
         ORDER BY lr.created_at DESC`,
        [user.id]
      );
    }

    // Leave balance summary (e.g. 21 days annual standard entitlement in Kenya)
    const annualTakenRes = await queryOne(
      `SELECT COALESCE(SUM(end_date - start_date + 1), 0) AS days_taken
       FROM leave_requests
       WHERE staff_id = $1 AND leave_type = 'annual' AND status = 'approved'
         AND EXTRACT(YEAR FROM start_date) = $2`,
      [user.id, new Date().getFullYear()]
    );
    const annualDaysTaken = parseInt(annualTakenRes.days_taken || 0, 10);
    const annualBalance = Math.max(0, 21 - annualDaysTaken);

    res.render('leave/list.njk', {
      title: isManager ? 'Leave Requests Management' : 'My Leave Requests',
      requests,
      isManager,
      pendingCount,
      annualBalance,
      annualDaysTaken,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /leave/apply - Leave request form
// ---------------------------------------------------------------------------
router.get('/apply', requireAuth, async (req, res, next) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    res.render('leave/apply.njk', {
      title: 'Apply for Leave',
      today,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

router.post('/apply/validate-step', requireAuth, async (req, res, next) => {
  try {
    const { _wizard_step: step, leave_type: leaveType, start_date: startDate, end_date: endDate, reason } = req.body;
    const validTypes = ['annual', 'sick', 'personal', 'maternity', 'paternity', 'compassionate', 'other'];
    if (step === '1') {
      if (!validTypes.includes(leaveType) || !startDate || !endDate) return res.status(400).json({ ok: false, message: 'Choose a leave type and both dates.' });
      const start = new Date(`${startDate}T00:00:00Z`); const end = new Date(`${endDate}T00:00:00Z`);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return res.status(400).json({ ok: false, message: 'Enter valid dates. The end date must not be before the start date.' });
      if (leaveType === 'annual') {
        const taken = await queryOne(`SELECT COALESCE(SUM(end_date - start_date + 1),0) AS days_taken FROM leave_requests WHERE staff_id=$1 AND leave_type='annual' AND status IN ('approved','pending') AND EXTRACT(YEAR FROM start_date)=EXTRACT(YEAR FROM $2::date)`, [req.session.user.id, startDate]);
        const requested = Math.floor((end - start) / 86400000) + 1;
        if (Number(taken?.days_taken || 0) + requested > 21) return res.status(400).json({ ok: false, message: 'This request exceeds your remaining 21-day annual leave allowance.' });
      }
      return wizardStepResponse(req, res, 'leave-request', 1, 3);
    }
    if (step === '2') return reason && reason.trim().length >= 5 ? wizardStepResponse(req, res, 'leave-request', 2, 3) : res.status(400).json({ ok: false, message: 'Add a short reason of at least five characters.' });
    return res.status(400).json({ ok: false, message: 'This step is not valid.' });
  } catch (error) { return next(error); }
});

// ---------------------------------------------------------------------------
// POST /leave/apply - Submit request
// ---------------------------------------------------------------------------
router.post('/apply', requireAuth, async (req, res, next) => {
  try {
    const blocked = guardWizardSubmission(req, res, 'leave-request', 3, 'Complete each leave request step before submitting.');
    if (blocked) return blocked;
    const { leave_type, start_date, end_date, reason } = req.body;
    const errors = validateRequired(['leave_type', 'start_date', 'end_date'], req.body);
    if (!reason || reason.trim().length < 5) errors.push('A reason of at least five characters is required.');
    if (errors.length > 0) {
      return res.render('leave/apply.njk', {
        title: 'Apply for Leave',
        flash_error: errors.join(' '),
        formData: req.body,
        today: new Date().toISOString().split('T')[0]
      });
    }

    const validTypes = ['annual', 'sick', 'personal', 'maternity', 'paternity', 'compassionate', 'other'];
    if (!validTypes.includes(leave_type)) {
      return res.render('leave/apply.njk', {
        title: 'Apply for Leave',
        flash_error: `Invalid leave type. Must be one of: ${validTypes.join(', ')}`,
        formData: req.body,
        today: new Date().toISOString().split('T')[0]
      });
    }

    if (leave_type === 'annual') {
      const taken = await queryOne(`SELECT COALESCE(SUM(end_date - start_date + 1),0) AS days_taken FROM leave_requests WHERE staff_id=$1 AND leave_type='annual' AND status IN ('approved','pending') AND EXTRACT(YEAR FROM start_date)=EXTRACT(YEAR FROM $2::date)`, [req.session.user.id, start_date]);
      const requested = Math.floor((new Date(`${end_date}T00:00:00Z`) - new Date(`${start_date}T00:00:00Z`)) / 86400000) + 1;
      if (Number(taken?.days_taken || 0) + requested > 21) return res.render('leave/apply.njk', { title: 'Apply for Leave', flash_error: 'This request exceeds the remaining 21-day annual leave allowance.', formData: req.body, today: new Date().toISOString().split('T')[0] });
    }

    if (new Date(end_date) < new Date(start_date)) {
      return res.render('leave/apply.njk', {
        title: 'Apply for Leave',
        flash_error: 'End date cannot be earlier than start date.',
        formData: req.body,
        today: new Date().toISOString().split('T')[0]
      });
    }

    const inserted = await queryOne(
      `INSERT INTO leave_requests (staff_id, leave_type, start_date, end_date, reason, status)
       VALUES ($1, $2, $3, $4, $5, 'pending')
       RETURNING id`,
      [req.session.user.id, leave_type, start_date, end_date, reason ? reason.trim() : null]
    );

    await logAudit(
      req.session.user.id,
      'APPLY_LEAVE',
      'leave_requests',
      inserted.id,
      null,
      { leave_type, start_date, end_date, reason }
    );

    await notifyRoles(['head_teacher', 'director'], 'leave',
      `New leave application from ${req.session.user.full_name} requires your decision.`,
      req.session.user.id);

    res.redirect('/leave?success=Leave+application+submitted+successfully');
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /leave/:id/decide - Director/HT approve or decline. Decline requires reason.
// ---------------------------------------------------------------------------
router.post('/:id/decide', requireAuth, async (req, res, next) => {
  try {
    const user = req.session.user;
    if (!canDecideLeave(user.role)) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied',
        message: 'Only Directors and Head Teachers can decide leave applications.',
        code: 403
      });
    }

    const { id } = req.params;
    const { decision, reason } = req.body;

    if (!['approved', 'declined'].includes(decision)) {
      return res.redirect('/leave?error=Decision+must+be+approved+or+declined');
    }

    if (decision === 'declined' && (!reason || !reason.trim())) {
      return res.redirect('/leave?error=Reason+is+required+when+declining+a+leave+request');
    }

    const existing = await queryOne(`SELECT * FROM leave_requests WHERE id = $1`, [id]);
    if (!existing) {
      return res.status(404).render('error.njk', {
        title: 'Not Found',
        message: 'Leave request not found.',
        code: 404
      });
    }

    if (decision === 'approved' && existing.leave_type === 'annual') {
      const used = await queryOne(`SELECT COALESCE(SUM(end_date-start_date+1),0) AS days_taken FROM leave_requests WHERE staff_id=$1 AND id<>$2 AND leave_type='annual' AND status='approved' AND EXTRACT(YEAR FROM start_date)=EXTRACT(YEAR FROM $3::date)`, [existing.staff_id, id, existing.start_date]);
      const requested = Math.round((new Date(existing.end_date).setUTCHours(0,0,0,0) - new Date(existing.start_date).setUTCHours(0,0,0,0)) / 86400000) + 1;
      if (Number(used?.days_taken || 0) + requested > 21) return res.redirect('/leave?error=Approval+would+exceed+the+21-day+annual+leave+allowance');
    }

    await transaction(async (client) => {
      // 1. Update status
      await client.query(
        `UPDATE leave_requests SET status = $1, updated_at = NOW() WHERE id = $2`,
        [decision, id]
      );

      // 2. Insert decision record
      await client.query(
        `INSERT INTO leave_decisions (request_id, decided_by, decision, reason, decided_at)
         VALUES ($1, $2, $3, $4, NOW())`,
        [id, user.id, decision, reason ? reason.trim() : null]
      );

      // 3. Log audit
      await client.query(
        `INSERT INTO audit_log (actor_id, action, table_name, record_id, before_data, after_data)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          user.id,
          decision === 'approved' ? 'APPROVE_LEAVE' : 'DECLINE_LEAVE',
          'leave_requests',
          id,
          JSON.stringify(existing),
          JSON.stringify({ status: decision, reason: reason ? reason.trim() : null })
        ]
      );
    });

    const applicant = await queryOne(`SELECT full_name FROM profiles WHERE id = $1`, [existing.staff_id]);
    const actionMsg = decision === 'approved'
      ? `Leave approved for ${applicant?.full_name || 'staff'}`
      : `Leave declined for ${applicant?.full_name || 'staff'}`;

    await createNotification(existing.staff_id, 'leave', actionMsg);

    res.redirect(`/leave?success=` + encodeURIComponent(actionMsg));
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /leave/log - Full log of all requests and statuses. Director, HT, Developer.
// ---------------------------------------------------------------------------
router.get('/log', requireAuth, async (req, res, next) => {
  try {
    const user = req.session.user;
    if (!canDecideLeave(user.role)) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied',
        message: 'Only Directors and Head Teachers can view the leave audit log.',
        code: 403
      });
    }

    const requests = await queryAll(
      `SELECT lr.*, p.full_name AS staff_name, p.role AS staff_role,
              ld.decision, ld.reason AS decision_reason, ld.decided_at,
              dec_p.full_name AS decided_by_name
       FROM leave_requests lr
       JOIN profiles p ON lr.staff_id = p.id
       LEFT JOIN leave_decisions ld ON ld.request_id = lr.id
       LEFT JOIN profiles dec_p ON ld.decided_by = dec_p.id
       ORDER BY lr.created_at DESC`
    );

    res.render('leave/list.njk', {
      title: 'Full Leave Request Log',
      requests,
      isManager: true,
      isLogView: true,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
