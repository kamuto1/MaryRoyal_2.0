'use strict';

const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll, transaction } = require('../db/connection');
const { requireAuth, requireRole, logAudit } = require('../middleware/auth');
const { createNotification } = require('../lib/notifications');

const MAX_BODY_LENGTH = 4000;

function validText(value) {
  const text = String(value || '').trim();
  return text && text.length <= MAX_BODY_LENGTH ? text : null;
}

function errorPage(res, code, title, message) {
  return res.status(code).render('error.njk', { code, title, message });
}

async function loadConversation(id) {
  return queryOne(
    `SELECT conversation.id, conversation.requester_id, conversation.subject,
            conversation.priority, conversation.status, conversation.created_at,
            conversation.updated_at, conversation.resolved_at,
            requester.full_name AS requester_name, requester.username AS requester_username,
            requester.role AS requester_role
     FROM developer_support_conversations conversation
     JOIN profiles requester ON requester.id = conversation.requester_id
     WHERE conversation.id = $1`,
    [id]
  );
}

function validId(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

router.param('id', (req, res, next, id) => {
  if (!validId(id)) return errorPage(res, 404, 'Not Found', 'Support conversation not found.');
  next();
});

async function loadMessages(id) {
  return queryAll(
    `SELECT message.id, message.body, message.created_at, message.author_id,
            author.full_name AS author_name, author.role AS author_role
     FROM developer_support_messages message
     JOIN profiles author ON author.id = message.author_id
     WHERE message.conversation_id = $1
     ORDER BY message.created_at ASC, message.id ASC`,
    [id]
  );
}

router.use(requireAuth, requireRole('developer'));

router.get('/', async (req, res, next) => {
  try {
    const view = req.query.view === 'tickets' ? 'tickets' : 'conversations';
    let conversations = [];
    let tickets = [];

    if (view === 'tickets') {
      tickets = await queryAll(
        `SELECT ticket.id, ticket.conversation_id, ticket.ticket_number, ticket.subject, ticket.priority,
                ticket.resolution_summary, ticket.resolved_at,
                requester.full_name AS requester_name, requester.role AS requester_role
         FROM developer_support_tickets ticket
         JOIN profiles requester ON requester.id = ticket.requester_id
         ORDER BY ticket.resolved_at DESC
         LIMIT 200`
      );
    } else {
      conversations = await queryAll(
        `SELECT conversation.id, conversation.subject, conversation.priority,
                conversation.status, conversation.updated_at,
                requester.full_name AS requester_name, requester.role AS requester_role,
                (SELECT message.body
                 FROM developer_support_messages message
                 WHERE message.conversation_id = conversation.id
                 ORDER BY message.created_at DESC, message.id DESC
                 LIMIT 1) AS last_message
         FROM developer_support_conversations conversation
         JOIN profiles requester ON requester.id = conversation.requester_id
         ORDER BY
           CASE WHEN conversation.priority = 'urgent'
                     AND conversation.status <> 'resolved' THEN 0 ELSE 1 END,
           CASE WHEN conversation.status = 'resolved' THEN 1 ELSE 0 END,
           conversation.updated_at DESC
         LIMIT 200`
      );
    }

    const counts = await queryOne(
      `SELECT
         COUNT(*) FILTER (WHERE status <> 'resolved')::int AS active,
         COUNT(*) FILTER (WHERE status <> 'resolved' AND priority = 'urgent')::int AS urgent,
         (SELECT COUNT(*)::int FROM developer_support_tickets) AS resolved
       FROM developer_support_conversations`
    );

    return res.render('dev/support.njk', {
      title: 'Developer Support',
      view,
      conversations,
      tickets,
      counts,
      selectedConversation: null,
      messages: [],
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const selectedConversation = await loadConversation(req.params.id);
    if (!selectedConversation) {
      return errorPage(res, 404, 'Not Found', 'Support conversation not found.');
    }
    const messages = await loadMessages(selectedConversation.id);
    const ticket = await queryOne(
      `SELECT ticket_number, resolution_summary, resolved_at
       FROM developer_support_tickets
       WHERE conversation_id = $1`,
      [selectedConversation.id]
    );

    return res.render('dev/support.njk', {
      title: 'Developer Support',
      view: 'conversations',
      conversations: [],
      tickets: [],
      counts: null,
      selectedConversation,
      messages,
      ticket,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/reply', async (req, res, next) => {
  try {
    const body = validText(req.body.body);
    if (!body) return res.redirect(`/dev/support/${encodeURIComponent(req.params.id)}?error=message`);

    const conversation = await transaction(async client => {
      const selected = await client.query(
        `SELECT id, requester_id, subject, status
         FROM developer_support_conversations
         WHERE id = $1
         FOR UPDATE`,
        [req.params.id]
      );
      const current = selected.rows[0];
      if (!current || current.status === 'resolved') return null;
      await client.query(
        `INSERT INTO developer_support_messages (conversation_id, author_id, body)
         VALUES ($1, $2, $3)`,
        [current.id, req.session.user.id, body]
      );
      await client.query(
        `UPDATE developer_support_conversations
         SET status = 'waiting_user', updated_at = NOW()
         WHERE id = $1`,
        [current.id]
      );
      return current;
    });

    if (!conversation) return errorPage(res, 404, 'Not Found', 'An active support conversation was not found.');
    await logAudit(req.session.user.id, 'REPLY_DEVELOPER_SUPPORT_CONVERSATION',
      'developer_support_conversations', conversation.id,
      { status: conversation.status }, { status: 'waiting_user' });
    await createNotification(conversation.requester_id, 'support',
      `Developer replied to your support request: ${conversation.subject}`);
    return res.redirect(`/dev/support/${conversation.id}?success=reply`);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/ask-resolution', async (req, res, next) => {
  try {
    const conversation = await transaction(async client => {
      const selected = await client.query(
        `SELECT id, requester_id, subject, status
         FROM developer_support_conversations
         WHERE id = $1
         FOR UPDATE`,
        [req.params.id]
      );
      const current = selected.rows[0];
      if (!current || current.status === 'resolved') return null;
      await client.query(
        `INSERT INTO developer_support_messages (conversation_id, author_id, body)
         VALUES ($1, $2, $3)`,
        [
          current.id,
          req.session.user.id,
          'I have applied a fix. Please confirm whether your issue is resolved, or reply with what is still not working.'
        ]
      );
      await client.query(
        `UPDATE developer_support_conversations
         SET status = 'awaiting_confirmation', updated_at = NOW()
         WHERE id = $1`,
        [current.id]
      );
      return current;
    });

    if (!conversation) return errorPage(res, 404, 'Not Found', 'An active support conversation was not found.');
    await logAudit(req.session.user.id, 'ASK_DEVELOPER_SUPPORT_RESOLUTION',
      'developer_support_conversations', conversation.id,
      { status: conversation.status }, { status: 'awaiting_confirmation' });
    await createNotification(conversation.requester_id, 'support',
      `Developer asked you to confirm whether the issue is resolved: ${conversation.subject}`);
    return res.redirect(`/dev/support/${conversation.id}?success=check`);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/resolve', async (req, res, next) => {
  try {
    const resolution = validText(req.body.resolution_summary);
    if (!resolution) {
      return res.redirect(`/dev/support/${encodeURIComponent(req.params.id)}?error=resolution`);
    }

    const result = await transaction(async client => {
      const selected = await client.query(
        `SELECT id, requester_id, subject, priority, status
         FROM developer_support_conversations
         WHERE id = $1
         FOR UPDATE`,
        [req.params.id]
      );
      const conversation = selected.rows[0];
      if (!conversation || conversation.status === 'resolved') return null;

      const finalMessage = `Resolved: ${resolution}`;
      await client.query(
        `INSERT INTO developer_support_messages (conversation_id, author_id, body)
         VALUES ($1, $2, $3)`,
        [conversation.id, req.session.user.id, finalMessage]
      );
      const messages = await client.query(
        `SELECT message.body, message.created_at, author.full_name AS author_name,
                author.role AS author_role
         FROM developer_support_messages message
         JOIN profiles author ON author.id = message.author_id
         WHERE message.conversation_id = $1
         ORDER BY message.created_at ASC, message.id ASC`,
        [conversation.id]
      );
      await client.query(
        `UPDATE developer_support_conversations
         SET status = 'resolved', resolved_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [conversation.id]
      );
      const ticket = await client.query(
        `INSERT INTO developer_support_tickets
           (conversation_id, requester_id, subject, priority, resolution_summary,
            conversation_snapshot, resolved_by)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
         RETURNING ticket_number`,
        [
          conversation.id,
          conversation.requester_id,
          conversation.subject,
          conversation.priority,
          resolution,
          JSON.stringify({
            conversation_id: conversation.id,
            subject: conversation.subject,
            priority: conversation.priority,
            messages: messages.rows
          }),
          req.session.user.id
        ]
      );
      return { conversation, ticketNumber: ticket.rows[0].ticket_number };
    });

    if (!result) return errorPage(res, 404, 'Not Found', 'An active support conversation was not found.');
    await logAudit(req.session.user.id, 'RESOLVE_DEVELOPER_SUPPORT_TICKET',
      'developer_support_tickets', result.conversation.id,
      { status: result.conversation.status },
      { status: 'resolved', ticket_number: result.ticketNumber });
    await createNotification(result.conversation.requester_id, 'support',
      `Your support request has been resolved. Reference: ${result.ticketNumber}`);
    return res.redirect(`/dev/support/${result.conversation.id}?success=resolved`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
