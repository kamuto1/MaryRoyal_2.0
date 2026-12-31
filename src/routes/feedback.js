const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { query, queryOne, queryAll } = require('../db/connection');
const { requireAuth, requireRole, logAudit, validateRequired } = require('../middleware/auth');
const { notifyRoles } = require('../lib/notifications');
const { metric } = require('@vercel/functions');
const { guardWizardSubmission, wizardStepResponse } = require('../lib/wizard-progress');

// Cryptographic non-reversible hash of user-agent + daily salt
// NO IP, NO user ID, NO persistent device ID
function generateDeviceHash(userAgent, dateStr) {
  const salt = process.env.FEEDBACK_SALT || 'mrs-feedback-anonymous-salt-2026';
  const day = dateStr || new Date().toISOString().split('T')[0];
  return crypto.createHash('sha256').update(`${userAgent || 'unknown'}:${salt}:${day}`).digest('hex');
}

// ---------------------------------------------------------------------------
// GET /feedback - Anonymous feedback form (Accessible to anyone / any logged in user)
// ---------------------------------------------------------------------------
router.get('/', (req, res) => {
  res.render('feedback/form.njk', {
    title: 'Anonymous Feedback Box',
    flash_success: req.query.success || null,
    flash_error: req.query.error || null
  });
});

router.post('/validate-step', (req, res) => {
  const validCategories = ['suggestion', 'concern', 'recommendation', 'other'];
  const body = String(req.body.body || '').trim();
  if (String(req.body._wizard_step || '') !== '1') return res.status(400).json({ ok: false, message: 'This feedback step is invalid.' });
  if (!validCategories.includes(req.body.category)) return res.status(400).json({ ok: false, message: 'Choose a feedback category.' });
  if (body.length < 5 || body.length > 10000) return res.status(400).json({ ok: false, message: 'Enter a message between 5 and 10,000 characters.' });
  return wizardStepResponse(req, res, 'anonymous-feedback', 1, 1);
});

// ---------------------------------------------------------------------------
// POST /feedback - Submit anonymous feedback
// CRITICAL: Store NO user ID, NO IP address, NO device ID
// ---------------------------------------------------------------------------
router.post('/', async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  try {
    const blocked = guardWizardSubmission(req, res, 'anonymous-feedback', 1, 'Complete the feedback step before submitting.', 'feedback/form.njk');
    if (blocked) return blocked;
    const { category, body } = req.body;
    const errors = validateRequired(['category', 'body'], req.body);
    if (String(body || '').trim().length < 5) errors.push('Feedback must be at least five characters.');
    if (errors.length > 0) {
      outcome = 'invalid';
      return res.status(400).render('feedback/form.njk', {
        title: 'Anonymous Feedback Box',
        flash_error: errors.join(' '),
        formData: req.body
      });
    }

    const validCategories = ['suggestion', 'concern', 'recommendation', 'other'];
    if (!validCategories.includes(category)) {
      outcome = 'invalid';
      return res.status(400).render('feedback/form.njk', {
        title: 'Anonymous Feedback Box',
        flash_error: `Category must be one of: ${validCategories.join(', ')}`,
        formData: req.body
      });
    }

    // Rate limiting: 5 submissions per day per device
    // Calculated using cryptographic non-reversible hash of user-agent + daily salt
    const userAgent = req.headers['user-agent'] || 'unknown';
    const todayStr = new Date().toISOString().split('T')[0];
    const deviceHash = generateDeviceHash(userAgent, todayStr);

    // Check count for today
    const rateCheck = await queryOne(
      `SELECT count FROM feedback_rate_limits WHERE device_hash = $1 AND submission_date = CURRENT_DATE`,
      [deviceHash]
    );

    if (rateCheck && parseInt(rateCheck.count, 10) >= 5) {
      outcome = 'rate_limited';
      return res.status(429).render('feedback/form.njk', {
        title: 'Anonymous Feedback Box',
        flash_error: 'Daily submission limit reached. You can submit up to 5 feedback messages per day from this browser.',
        formData: req.body
      });
    }

    // Update rate limit count
    await query(
      `INSERT INTO feedback_rate_limits (device_hash, submission_date, count)
       VALUES ($1, CURRENT_DATE, 1)
       ON CONFLICT (device_hash, submission_date)
       DO UPDATE SET count = feedback_rate_limits.count + 1`,
      [deviceHash]
    );

    // Insert feedback WITHOUT any user ID, IP address, or device identifier
    await query(
      `INSERT INTO feedback_submissions (category, body, status)
       VALUES ($1, $2, 'unread')`,
      [category, body.trim()]
    );

    await notifyRoles(['head_teacher', 'director'], 'feedback',
      'New anonymous feedback has been submitted and needs review.');

    outcome = 'success';
    return res.render('feedback/form.njk', {
      title: 'Anonymous Feedback Box',
      submitted: true,
      flash_success: 'Thank you. Your feedback has been received anonymously and will be reviewed by the school leadership.'
    });
  } catch (err) {
    return next(err);
  } finally {
    metric('feedback.submissions', 1, { outcome });
    metric('feedback.submission.duration_ms', performance.now() - startedAt);
  }
});

// ---------------------------------------------------------------------------
// GET /feedback/manage - Director & HT view feedback by category & date
// ---------------------------------------------------------------------------
router.get('/manage', requireAuth, requireRole('director', 'head_teacher'), async (req, res, next) => {
  try {
    const category = (req.query.category || '').trim();
    const status = (req.query.status || '').trim();

    let whereConditions = [];
    let params = [];

    if (category) {
      params.push(category);
      whereConditions.push(`category = $${params.length}`);
    }

    if (status) {
      params.push(status);
      whereConditions.push(`status = $${params.length}`);
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

    const feedbackList = await queryAll(
      `SELECT id, category, body, status, created_at, updated_at
       FROM feedback_submissions
       ${whereClause}
       ORDER BY created_at DESC`,
      params
    );

    // Stats
    const statsRes = await queryAll(
      `SELECT status, COUNT(*) AS count FROM feedback_submissions GROUP BY status`
    );
    const stats = { unread: 0, read: 0, actioned: 0 };
    statsRes.forEach(r => {
      stats[r.status] = parseInt(r.count, 10);
    });

    res.render('feedback/manage.njk', {
      title: 'Manage Anonymous Feedback',
      feedbackList,
      stats,
      selectedCategory: category,
      selectedStatus: status,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /feedback/:id/status - Update feedback status (unread, read, actioned)
// ---------------------------------------------------------------------------
router.post('/:id/status', requireAuth, requireRole('director', 'head_teacher'), async (req, res, next) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!['unread', 'read', 'actioned'].includes(status)) {
      return res.redirect('/feedback/manage?error=Invalid+status');
    }

    const existing = await queryOne(`SELECT * FROM feedback_submissions WHERE id = $1`, [id]);
    if (!existing) {
      return res.status(404).render('error.njk', {
        title: 'Not Found',
        message: 'Feedback entry not found.',
        code: 404
      });
    }

    await query(
      `UPDATE feedback_submissions SET status = $1, updated_at = NOW() WHERE id = $2`,
      [status, id]
    );

    await logAudit(
      req.session.user.id,
      'UPDATE_FEEDBACK_STATUS',
      'feedback_submissions',
      id,
      { status: existing.status },
      { status }
    );

    res.redirect('/feedback/manage?success=Feedback+status+updated');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.generateDeviceHash = generateDeviceHash;
