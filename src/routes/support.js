'use strict';

const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll, transaction } = require('../db/connection');
const { requireAuth, logAudit } = require('../middleware/auth');
const { notifyRoles, createNotification } = require('../lib/notifications');

const MAX_SUBJECT_LENGTH = 160;
const MAX_BODY_LENGTH = 4000;

function renderSupport(res, options = {}) {
  return res.render('support/index.njk', {
    title: 'Private Developer Support',
    conversations: [],
    selectedConversation: null,
    messages: [],
    showNewRequest: false,
    flash_success: null,
    flash_error: null,
    ...options
  });
}

function errorPage(res, code, title, message) {
  return res.status(code).render('error.njk', { code, title, message });
}

function validText(value, maxLength) {
  const text = String(value || '').trim();
  return text && text.length <= maxLength ? text : null;
}

function validId(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

router.param('id', (req, res, next, id) => {
  if (!validId(id)) return errorPage(res, 404, 'Not Found', 'Support conversation not found.');
  next();
});

async function loadConversation(id) {
  return queryOne(
    `SELECT conversation.id, conversation.requester_id, conversation.subject,
            conversation.priority, conversation.status, conversation.created_at,
            conversation.updated_at, conversation.resolved_at,
            requester.full_name AS requester_name, requester.role AS requester_role
     FROM developer_support_conversations conversation
     JOIN profiles requester ON requester.id = conversation.requester_id
     WHERE conversation.id = $1`,
    [id]
  );
}

async function loadMessages(id) {
  return queryAll(
    `SELECT message.id, message.body, message.created_at, message.author_id,
            COALESCE(author.full_name, 'Developer') AS author_name,
            COALESCE(author.role, 'developer') AS author_role
     FROM developer_support_messages message
     LEFT JOIN profiles author ON author.id = message.author_id
     WHERE message.conversation_id = $1
     ORDER BY message.created_at ASC, message.id ASC`,
    [id]
  );
}

router.get('/', requireAuth, async (req, res, next) => {
  try {
    if (req.session.user.role === 'developer') return res.redirect('/dev/support');

    const conversations = await queryAll(
      `SELECT conversation.id, conversation.subject, conversation.priority,
              conversation.status, conversation.updated_at,
              (SELECT message.body
               FROM developer_support_messages message
               WHERE message.conversation_id = conversation.id
               ORDER BY message.created_at DESC, message.id DESC
               LIMIT 1) AS last_message
       FROM developer_support_conversations conversation
       WHERE conversation.requester_id = $1
       ORDER BY conversation.updated_at DESC
       LIMIT 100`,
      [req.session.user.id]
    );

    if (req.query.id && !validId(req.query.id)) {
      return errorPage(res, 404, 'Not Found', 'Support conversation not found.');
    }

    const showNewRequest = req.query.new === '1';
    const selectedConversation = req.query.id
      ? await loadConversation(req.query.id)
      : null;
    if (req.query.id && (!selectedConversation
        || selectedConversation.requester_id !== req.session.user.id)) {
      return errorPage(res, 404, 'Not Found', 'Support conversation not found.');
    }

    const messages = selectedConversation
      ? await loadMessages(selectedConversation.id)
      : [];

    return renderSupport(res, {
      conversations,
      selectedConversation,
      messages,
      showNewRequest,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireAuth, async (req, res, next) => {
  try {
    if (req.session.user.role === 'developer') return res.redirect('/dev/support');

    const subject = validText(req.body.subject, MAX_SUBJECT_LENGTH);
    const body = validText(req.body.body, MAX_BODY_LENGTH);
    const priority = String(req.body.priority || 'normal');
    const errors = [];
    if (!subject || subject.length < 3) errors.push('Enter a subject between 3 and 160 characters.');
    if (!body) errors.push(`Write a message of up to ${MAX_BODY_LENGTH} characters.`);
    if (!['normal', 'urgent'].includes(priority)) errors.push('Choose normal or urgent priority.');
    if (errors.length) {
      return res.status(400).render('support/index.njk', {
        title: 'Private Developer Support',
        conversations: [],
        selectedConversation: null,
        messages: [],
        showNewRequest: true,
        formData: { subject: String(req.body.subject || ''), body: String(req.body.body || ''), priority },
        flash_error: errors.join(' ')
      });
    }

    const conversation = await transaction(async client => {
      const created = await client.query(
        `INSERT INTO developer_support_conversations (requester_id, subject, priority)
         VALUES ($1, $2, $3)
         RETURNING id`,
        [req.session.user.id, subject, priority]
      );
      await client.query(
        `INSERT INTO developer_support_messages (conversation_id, author_id, body)
         VALUES ($1, $2, $3)`,
        [created.rows[0].id, req.session.user.id, body]
      );
      return created.rows[0];
    });

    await logAudit(req.session.user.id, 'CREATE_DEVELOPER_SUPPORT_CONVERSATION',
      'developer_support_conversations', conversation.id, null, { priority });
    await notifyRoles(['developer'], 'support',
      `${priority === 'urgent' ? 'Urgent ' : ''}private support request: ${subject}`,
      req.session.user.id);

    return res.redirect(`/support?id=${conversation.id}&success=sent`);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/reply', requireAuth, async (req, res, next) => {
  try {
    if (req.session.user.role === 'developer') return res.redirect('/dev/support');
    const body = validText(req.body.body, MAX_BODY_LENGTH);
    if (!body) {
      return res.redirect(`/support?id=${encodeURIComponent(req.params.id)}&error=message`);
    }

    const result = await transaction(async client => {
      const selected = await client.query(
        `SELECT id, subject, priority, status
         FROM developer_support_conversations
         WHERE id = $1 AND requester_id = $2
         FOR UPDATE`,
        [req.params.id, req.session.user.id]
      );
      const conversation = selected.rows[0];
      if (!conversation || conversation.status === 'resolved') return null;

      await client.query(
        `INSERT INTO developer_support_messages (conversation_id, author_id, body)
         VALUES ($1, $2, $3)`,
        [conversation.id, req.session.user.id, body]
      );
      await client.query(
        `UPDATE developer_support_conversations
         SET status = 'open', updated_at = NOW()
         WHERE id = $1`,
        [conversation.id]
      );
      return conversation;
    });

    if (!result) return errorPage(res, 404, 'Not Found', 'An active support conversation was not found.');

    await logAudit(req.session.user.id, 'REPLY_DEVELOPER_SUPPORT_CONVERSATION',
      'developer_support_conversations', result.id, { status: result.status }, { status: 'open' });
    await notifyRoles(['developer'], 'support',
      `New reply in private support conversation: ${result.subject}`,
      req.session.user.id);
    return res.redirect(`/support?id=${result.id}&success=reply`);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/confirmation', requireAuth, async (req, res, next) => {
  try {
    if (req.session.user.role === 'developer') return res.redirect('/dev/support');
    const answer = String(req.body.answer || '');
    if (!['solved', 'not_yet'].includes(answer)) {
      return res.redirect(`/support?id=${encodeURIComponent(req.params.id)}&error=answer`);
    }

    const status = answer === 'solved' ? 'awaiting_developer' : 'open';
    const body = answer === 'solved'
      ? 'I confirm this issue is resolved. Please close the support ticket.'
      : 'This issue is not resolved yet. I still need help.';
    const conversation = await transaction(async client => {
      const selected = await client.query(
        `SELECT id, subject, status
         FROM developer_support_conversations
         WHERE id = $1 AND requester_id = $2 AND status = 'awaiting_confirmation'
         FOR UPDATE`,
        [req.params.id, req.session.user.id]
      );
      if (!selected.rows[0]) return null;

      await client.query(
        `INSERT INTO developer_support_messages (conversation_id, author_id, body)
         VALUES ($1, $2, $3)`,
        [req.params.id, req.session.user.id, body]
      );
      await client.query(
        `UPDATE developer_support_conversations SET status = $1, updated_at = NOW()
         WHERE id = $2`,
        [status, req.params.id]
      );
      return selected.rows[0];
    });

    if (!conversation) return errorPage(res, 404, 'Not Found', 'A confirmation request was not found.');
    await logAudit(req.session.user.id, 'CONFIRM_DEVELOPER_SUPPORT_STATUS',
      'developer_support_conversations', conversation.id,
      { status: conversation.status }, { status });
    await notifyRoles(['developer'], 'support',
      `Requester replied to the resolution check: ${conversation.subject}`,
      req.session.user.id);
    return res.redirect(`/support?id=${conversation.id}&success=confirmation`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
