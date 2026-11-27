const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll } = require('../db/connection');
const { requireAuth, logAudit } = require('../middleware/auth');
const { notifyRoles } = require('../lib/notifications');

// Teaching staff write; the school leadership reads. No other role can open
// either side of the anonymous inbox.
const SENDER_ROLES = ['teacher', 'senior_teacher'];
const ADMIN_ROLES = ['director', 'head_teacher', 'deputy'];
const VIEW_ROLES = [...SENDER_ROLES, ...ADMIN_ROLES];
const CATEGORIES = ['general', 'concern', 'suggestion', 'other'];
const MAX_BODY_LENGTH = 2000;

function isAdmin(role) {
  return ADMIN_ROLES.includes(role);
}

function accessDenied(res) {
  return res.status(403).render('error.njk', {
    title: 'Access Denied',
    message: 'Private messages are available to teaching staff and school leadership only.',
    code: 403
  });
}

function renderInbox(res, options) {
  return res.render('messages/index.njk', Object.assign({
    title: 'Private Messages',
    isAdmin: true,
    messages: [],
    flash_success: null,
    flash_error: null
  }, options));
}

function renderCompose(res, options) {
  return res.render('messages/index.njk', Object.assign({
    title: 'Message School Administration',
    isAdmin: false,
    formData: {},
    categories: CATEGORIES,
    flash_success: null,
    flash_error: null
  }, options));
}

// ---------------------------------------------------------------------------
// GET /messages - teachers compose, leadership reviews the anonymous inbox
// ---------------------------------------------------------------------------
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const role = req.session.user.role;
    if (!VIEW_ROLES.includes(role)) return accessDenied(res);

    if (isAdmin(role)) {
      // Only the five anonymous columns are ever selected or rendered.
      const messages = await queryAll(
        `SELECT id, body, created_at, status, category
         FROM anonymous_teacher_messages
         ORDER BY created_at DESC`
      );
      return renderInbox(res, {
        messages,
        flash_success: req.query.sent ? 'Your message was sent anonymously.'
          : (req.query.success || (req.query.updated ? 'Message updated.' : null)),
        flash_error: req.query.error || null
      });
    }

    return renderCompose(res, {
      flash_success: req.query.sent ? 'Your message was sent anonymously.' : null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /messages - submit a message with no sender information whatsoever.
// Deliberately no audit-log entry: it would record the sender's account id.
// ---------------------------------------------------------------------------
router.post('/', requireAuth, async (req, res, next) => {
  try {
    const role = req.session.user.role;
    if (!SENDER_ROLES.includes(role)) return accessDenied(res);

    const body = String(req.body.body || '').trim();
    const category = String(req.body.category || '').trim();

    if (!body) {
      return res.status(400).render('messages/index.njk', {
        title: 'Message School Administration',
        isAdmin: false,
        formData: { body: '', category },
        categories: CATEGORIES,
        flash_error: 'Please write a message before sending.'
      });
    }
    if (body.length > MAX_BODY_LENGTH) {
      return res.status(400).render('messages/index.njk', {
        title: 'Message School Administration',
        isAdmin: false,
        formData: { body, category },
        categories: CATEGORIES,
        flash_error: `Messages must be ${MAX_BODY_LENGTH} characters or fewer.`
      });
    }
    if (category && !CATEGORIES.includes(category)) {
      return res.status(400).render('messages/index.njk', {
        title: 'Message School Administration',
        isAdmin: false,
        formData: { body, category },
        categories: CATEGORIES,
        flash_error: 'Choose one of the listed categories, or leave it blank.'
      });
    }

    // Only content fields are inserted. No account id, name, network address,
    // device value or rate-limit token is attached to the message row.
    await query(
      `INSERT INTO anonymous_teacher_messages (body, category, status)
       VALUES ($1, $2, 'unread')`,
      [body, category || null]
    );

    await notifyRoles(ADMIN_ROLES, 'messages',
      'A new anonymous staff message is waiting in the administration inbox.');

    res.redirect('/messages?sent=1');
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /messages/:id/read and /messages/:id/archive - leadership only
// ---------------------------------------------------------------------------
async function updateStatus(req, res, next, status, successMessage) {
  try {
    if (!isAdmin(req.session.user.role)) return accessDenied(res);

    const message = await queryOne(
      `SELECT id, status FROM anonymous_teacher_messages WHERE id = $1`,
      [req.params.id]
    );
    if (!message) {
      return res.status(404).render('error.njk', {
        title: 'Not Found',
        message: 'Message not found.',
        code: 404
      });
    }

    await query(
      `UPDATE anonymous_teacher_messages SET status = $1 WHERE id = $2`,
      [status, req.params.id]
    );

    // The actor recorded here is the receiver, never the anonymous sender.
    await logAudit(req.session.user.id, 'UPDATE_ANONYMOUS_MESSAGE_STATUS',
      'anonymous_teacher_messages', message.id, { status: message.status }, { status });

    res.redirect(`/messages?updated=1&success=${encodeURIComponent(successMessage)}`);
  } catch (err) {
    next(err);
  }
}

router.post('/:id/read', requireAuth,
  (req, res, next) => updateStatus(req, res, next, 'read', 'Message marked as read.'));
router.post('/:id/archive', requireAuth,
  (req, res, next) => updateStatus(req, res, next, 'archived', 'Message archived.'));

module.exports = router;
