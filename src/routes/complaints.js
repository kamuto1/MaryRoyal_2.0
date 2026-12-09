const express = require('express');
const router = express.Router();
const { metric } = require('@vercel/functions');
const { query, queryOne, queryAll } = require('../db/connection');
const { requireAuth, logAudit, validateRequired } = require('../middleware/auth');
const { notifyRoles, notifyUsers } = require('../lib/notifications');

function canManageComplaints(role) {
  return ['head_teacher', 'director'].includes(role);
}

async function getComplaintRecipients(user) {
  if (user.role !== 'director') return [];
  return queryAll(
    `SELECT id, full_name, role
     FROM profiles
     WHERE status = 'active' AND id <> $1
     ORDER BY full_name, role`,
    [user.id]
  );
}

// ---------------------------------------------------------------------------
// GET /complaints - List complaints
// HT/Director/Developer sees all; Learner/Parent/Staff sees own
// ---------------------------------------------------------------------------
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const user = req.session.user;
    const isManager = canManageComplaints(user.role);

    let complaints;
    if (isManager) {
      complaints = await queryAll(
        `SELECT c.*, p.full_name AS complainant_name, p.role AS complainant_role, p.phone, p.email,
                recipient.full_name AS recipient_name
         FROM complaints c
         JOIN profiles p ON c.from_user_id = p.id
         LEFT JOIN profiles recipient ON recipient.id = c.to_user_id
         ORDER BY (CASE WHEN c.status = 'pending' THEN 0 WHEN c.status = 'reviewed' THEN 1 ELSE 2 END), c.created_at DESC`
      );
    } else {
      complaints = await queryAll(
        `SELECT c.*, p.full_name AS complainant_name, p.role AS complainant_role,
                recipient.full_name AS recipient_name
         FROM complaints c
         JOIN profiles p ON c.from_user_id = p.id
         LEFT JOIN profiles recipient ON recipient.id = c.to_user_id
         WHERE c.from_user_id = $1 OR c.to_user_id = $1
         ORDER BY c.created_at DESC`,
        [user.id]
      );
    }

    res.render('complaints/list.njk', {
      title: 'Complaints & Inquiries',
      complaints,
      isManager,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /complaints/new - Submit form. Learner, Parent, Staff
// ---------------------------------------------------------------------------
router.get('/new', requireAuth, async (req, res, next) => {
  try {
    const recipients = await getComplaintRecipients(req.session.user);
    return res.render('complaints/new.njk', {
      title: 'Submit a Complaint or Concern',
      recipients,
      flash_error: req.query.error || null
    });
  } catch (error) {
    return next(error);
  }
});

// ---------------------------------------------------------------------------
// POST /complaints/new - Create complaint
// ---------------------------------------------------------------------------
router.post('/new', requireAuth, async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  try {
    const user = req.session.user;
    const body = String(req.body.body || '').trim();
    const errors = validateRequired(['body'], { body });
    const recipientId = String(req.body.to_user_id || '').trim();
    let targetId = null;
    if (recipientId && user.role !== 'director') {
      errors.push('Only the Director can send a complaint directly to another user.');
    } else if (recipientId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(recipientId)) {
      errors.push('Choose a valid recipient.');
    } else if (recipientId) {
      const target = await queryOne(
        'SELECT id FROM profiles WHERE id = $1 AND status = $2 AND id <> $3',
        [recipientId, 'active', user.id]
      );
      if (!target) errors.push('The selected recipient is no longer available.');
      else targetId = target.id;
    }
    if (body.length > 12000) errors.push('Complaint details must be 12,000 characters or fewer.');

    if (errors.length > 0) {
      outcome = 'validation_error';
      const recipients = await getComplaintRecipients(user);
      return res.status(400).render('complaints/new.njk', {
        title: 'Submit a Complaint or Concern',
        flash_error: errors.join(' '),
        formData: req.body,
        recipients
      });
    }

    const inserted = await queryOne(
      `INSERT INTO complaints (from_user_id, to_user_id, body, status)
       VALUES ($1, $2, $3, 'pending')
       RETURNING id`,
      [user.id, targetId, body]
    );

    await logAudit(
      user.id,
      'SUBMIT_COMPLAINT',
      'complaints',
      inserted.id,
      null,
      { body, to_user_id: targetId }
    );

    if (targetId) {
      await notifyUsers([targetId], 'complaints', 'A new complaint has been sent to you by the Director.');
    } else {
      await notifyRoles(['head_teacher', 'director'], 'complaints',
        'A new confidential complaint has been submitted and needs review.');
    }

    outcome = 'success';
    const successMessage = targetId
      ? 'Your complaint has been sent to the selected user and school leadership.'
      : 'Your complaint has been submitted and will be reviewed by the school administration.';
    return res.redirect(`/complaints?success=${encodeURIComponent(successMessage)}`);
  } catch (err) {
    return next(err);
  } finally {
    metric('complaints.submitted', 1, { outcome });
    metric('complaints.submit.duration_ms', performance.now() - startedAt, { outcome });
  }
});

// ---------------------------------------------------------------------------
// POST /complaints/:id/status - Update status (pending, reviewed, resolved)
// Roles: HT, Director, Developer
// ---------------------------------------------------------------------------
router.post('/:id/status', requireAuth, async (req, res, next) => {
  try {
    const user = req.session.user;
    if (!canManageComplaints(user.role)) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied',
        message: 'You do not have permission to update complaint statuses.',
        code: 403
      });
    }

    const { id } = req.params;
    const { status } = req.body;

    if (!['pending', 'reviewed', 'resolved'].includes(status)) {
      return res.redirect('/complaints?error=Invalid+status');
    }

    const existing = await queryOne(`SELECT * FROM complaints WHERE id = $1`, [id]);
    if (!existing) {
      return res.status(404).render('error.njk', {
        title: 'Not Found',
        message: 'Complaint not found.',
        code: 404
      });
    }

    await query(
      `UPDATE complaints SET status = $1, updated_at = NOW() WHERE id = $2`,
      [status, id]
    );

    await logAudit(
      user.id,
      'UPDATE_COMPLAINT_STATUS',
      'complaints',
      id,
      { status: existing.status },
      { status }
    );

    res.redirect('/complaints?success=Complaint+status+updated+successfully');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
