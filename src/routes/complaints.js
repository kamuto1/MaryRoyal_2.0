const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll } = require('../db/connection');
const { requireAuth, logAudit, validateRequired } = require('../middleware/auth');
const { notifyRoles } = require('../lib/notifications');

function canManageComplaints(role) {
  return ['head_teacher', 'director'].includes(role);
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
        `SELECT c.*, p.full_name AS complainant_name, p.role AS complainant_role, p.phone, p.email
         FROM complaints c
         JOIN profiles p ON c.from_user_id = p.id
         ORDER BY (CASE WHEN c.status = 'pending' THEN 0 WHEN c.status = 'reviewed' THEN 1 ELSE 2 END), c.created_at DESC`
      );
    } else {
      complaints = await queryAll(
        `SELECT c.*, p.full_name AS complainant_name, p.role AS complainant_role
         FROM complaints c
         JOIN profiles p ON c.from_user_id = p.id
         WHERE c.from_user_id = $1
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
router.get('/new', requireAuth, (req, res) => {
  res.render('complaints/new.njk', {
    title: 'Submit a Complaint or Concern',
    flash_error: req.query.error || null
  });
});

// ---------------------------------------------------------------------------
// POST /complaints/new - Create complaint
// ---------------------------------------------------------------------------
router.post('/new', requireAuth, async (req, res, next) => {
  try {
    const { body } = req.body;
    const errors = validateRequired(['body'], req.body);
    if (errors.length > 0) {
      return res.render('complaints/new.njk', {
        title: 'Submit a Complaint or Concern',
        flash_error: 'Complaint description is required.',
        formData: req.body
      });
    }

    const inserted = await queryOne(
      `INSERT INTO complaints (from_user_id, body, status)
       VALUES ($1, $2, 'pending')
       RETURNING id`,
      [req.session.user.id, body.trim()]
    );

    await logAudit(
      req.session.user.id,
      'SUBMIT_COMPLAINT',
      'complaints',
      inserted.id,
      null,
      { body: body.trim() }
    );

    await notifyRoles(['head_teacher', 'director'], 'complaints',
      'A new confidential complaint has been submitted and needs review.');

    res.redirect('/complaints?success=Your+complaint+has+been+submitted+and+will+be+reviewed+by+the+school+administration.');
  } catch (err) {
    next(err);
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
