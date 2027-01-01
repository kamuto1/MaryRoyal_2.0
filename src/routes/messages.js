const express = require('express');
const router = express.Router();
const { createHash, randomBytes } = require('node:crypto');
const { query, queryOne, queryAll } = require('../db/connection');
const { requireAuth, logAudit } = require('../middleware/auth');
const { notifyRoles } = require('../lib/notifications');
const { metric } = require('@vercel/functions');

// Teaching staff write; the school leadership reads. No other role can open
// either side of the anonymous inbox.
const SENDER_ROLES = ['teacher', 'senior_teacher'];
const ADMIN_ROLES = ['director', 'head_teacher'];
const VIEW_ROLES = [...SENDER_ROLES, ...ADMIN_ROLES];
const CATEGORIES = ['general', 'concern', 'suggestion', 'other'];
const MAX_BODY_LENGTH = 2000;
const REPLY_KEY_BYTES = 24;

function hashReplyKey(replyKey) {
  return createHash('sha256').update(replyKey).digest('hex');
}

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
    replyThread: null,
    replyAccessCode: null,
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
      // The reply key hash remains private; only message content and replies are rendered.
      const messages = await queryAll(
        `SELECT m.id, m.body, m.created_at, m.status, m.category,
                m.reply_key_hash IS NOT NULL AS can_reply,
                COALESCE((
                  SELECT json_agg(
                    json_build_object('body', reply.body, 'created_at', reply.created_at)
                    ORDER BY reply.created_at
                  )
                  FROM anonymous_teacher_message_replies reply
                  WHERE reply.message_id = m.id
                ), '[]'::json) AS replies
         FROM anonymous_teacher_messages m
         ORDER BY m.created_at DESC, m.id DESC`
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
// POST /messages - submit an anonymous message with a private reply access key.
// Deliberately no audit-log entry: it would record the sender's account id.
// ---------------------------------------------------------------------------
router.post('/', requireAuth, async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  try {
    const role = req.session.user.role;
    if (!SENDER_ROLES.includes(role)) {
      outcome = 'forbidden';
      return accessDenied(res);
    }

    const body = String(req.body.body || '').trim();
    const category = String(req.body.category || '').trim();

    if (!body) {
      outcome = 'invalid';
      return res.status(400).render('messages/index.njk', {
        title: 'Message School Administration',
        isAdmin: false,
        formData: { body: '', category },
        categories: CATEGORIES,
        flash_error: 'Please write a message before sending.'
      });
    }
    if (body.length > MAX_BODY_LENGTH) {
      outcome = 'invalid';
      return res.status(400).render('messages/index.njk', {
        title: 'Message School Administration',
        isAdmin: false,
        formData: { body, category },
        categories: CATEGORIES,
        flash_error: `Messages must be ${MAX_BODY_LENGTH} characters or fewer.`
      });
    }
    if (category && !CATEGORIES.includes(category)) {
      outcome = 'invalid';
      return res.status(400).render('messages/index.njk', {
        title: 'Message School Administration',
        isAdmin: false,
        formData: { body, category },
        categories: CATEGORIES,
        flash_error: 'Choose one of the listed categories, or leave it blank.'
      });
    }

    // The returned code is a bearer key for replies; only its hash is stored.
    const replyAccessCode = randomBytes(REPLY_KEY_BYTES).toString('base64url');
    await query(
      `INSERT INTO anonymous_teacher_messages (body, category, status, reply_key_hash)
       VALUES ($1, $2, 'unread', $3)`,
      [body, category || null, hashReplyKey(replyAccessCode)]
    );

    await notifyRoles(ADMIN_ROLES, 'messages',
      'A new anonymous staff message is waiting in the administration inbox.');

    outcome = 'success';
    res.set('Cache-Control', 'no-store');
    return renderCompose(res, {
      submitted: true,
      replyAccessCode,
      flash_success: 'Your message was sent anonymously.'
    });
  } catch (err) {
    return next(err);
  } finally {
    metric('anonymous_teacher_messages.submissions', 1, { outcome });
    metric('anonymous_teacher_messages.submission.duration_ms', performance.now() - startedAt);
  }
});

router.get('/replies', requireAuth, (req, res) => {
  if (!SENDER_ROLES.includes(req.session.user.role)) return accessDenied(res);
  return renderCompose(res, { showReplyLookup: true });
});

router.post('/replies', requireAuth, async (req, res, next) => {
  try {
    if (!SENDER_ROLES.includes(req.session.user.role)) return accessDenied(res);

    const replyAccessCode = String(req.body.reply_access_code || '').trim();
    const rows = /^[A-Za-z0-9_-]{32}$/.test(replyAccessCode)
      ? await queryAll(
        `SELECT * FROM get_anonymous_message_thread($1)`,
        [hashReplyKey(replyAccessCode)]
      )
      : [];

    if (!rows.length) {
      return res.status(404).render('messages/index.njk', {
        title: 'Message School Administration',
        isAdmin: false,
        categories: CATEGORIES,
        formData: {},
        showReplyLookup: true,
        flash_error: 'That reply access code was not found. Check the code and try again.'
      });
    }

    const first = rows[0];
    return renderCompose(res, {
      showReplyLookup: true,
      replyThread: {
        body: first.message_body,
        category: first.message_category,
        createdAt: first.message_created_at,
        replies: rows.filter(row => row.reply_body).map(row => ({
          body: row.reply_body,
          createdAt: row.reply_created_at
        }))
      }
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/reply', requireAuth, async (req, res, next) => {
  try {
    if (!isAdmin(req.session.user.role)) return accessDenied(res);

    const body = String(req.body.body || '').trim();
    if (!body || body.length > MAX_BODY_LENGTH) {
      return res.redirect(`/messages?error=${encodeURIComponent(
        body ? `Replies must be ${MAX_BODY_LENGTH} characters or fewer.` : 'Write a reply before sending.'
      )}`);
    }

    const message = await queryOne(
      `SELECT id, reply_key_hash FROM anonymous_teacher_messages WHERE id = $1`,
      [req.params.id]
    );
    if (!message) {
      return res.status(404).render('error.njk', {
        title: 'Not Found',
        message: 'Message not found.',
        code: 404
      });
    }
    if (!message.reply_key_hash) {
      return res.redirect('/messages?error=Replies+are+not+available+for+older+messages.');
    }

    await query(
      `INSERT INTO anonymous_teacher_message_replies (message_id, body)
       VALUES ($1, $2)`,
      [message.id, body]
    );
    await logAudit(req.session.user.id, 'REPLY_ANONYMOUS_MESSAGE',
      'anonymous_teacher_messages', message.id, null, { reply_length: body.length });

    return res.redirect('/messages?success=Private+reply+sent.');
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
