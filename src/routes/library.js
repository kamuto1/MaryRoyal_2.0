'use strict';

const express = require('express');
const { metric } = require('@vercel/functions');
const { queryAll, transaction } = require('../db/connection');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();
const LIBRARY_MANAGERS = ['deputy', 'senior_teacher', 'director'];
const LOAN_STATUS_LABELS = {
  awaiting_receipt: 'Awaiting teacher receipt',
  issued: 'Received by teacher',
  return_requested: 'Return requested',
  returned: 'Return confirmed',
  lost: 'Reported lost'
};

function measured(name, handler) {
  return async (req, res, next) => {
    const startedAt = performance.now();
    let outcome = 'error';
    const setOutcome = (value) => { outcome = value; };

    try {
      const result = await handler(req, res, setOutcome);
      if (outcome === 'error' && res.statusCode < 400) outcome = 'success';
      return result;
    } catch (error) {
      outcome = 'error';
      return next(error);
    } finally {
      metric(name, 1, { outcome });
      metric(`${name}.duration_ms`, performance.now() - startedAt, { outcome });
    }
  };
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value || ''));
}

function redirectMessage(res, kind, message) {
  return res.redirect(`/library?${kind}=${encodeURIComponent(message)}`);
}

async function writeAudit(client, actorId, action, recordId, beforeData, afterData) {
  await client.query(
    `INSERT INTO audit_log (actor_id, action, table_name, record_id, before_data, after_data)
     VALUES ($1, $2, 'library_book_loans', $3, $4, $5)`,
    [
      actorId,
      action,
      recordId,
      beforeData ? JSON.stringify(beforeData) : null,
      afterData ? JSON.stringify(afterData) : null
    ]
  );
}

async function loadBooks() {
  return queryAll(
    `SELECT b.id, b.title, b.author, b.isbn, b.total_copies,
            COALESCE(lost.lost_copies, 0)::int AS lost_copies,
            b.total_copies - COALESCE(active.active_copies, 0)::int
              - COALESCE(lost.lost_copies, 0)::int AS available_copies
     FROM library_books b
     LEFT JOIN (
       SELECT book_id, COUNT(*)::int AS active_copies
       FROM library_book_loans
       WHERE status IN ('awaiting_receipt', 'issued', 'return_requested')
       GROUP BY book_id
     ) active ON active.book_id = b.id
     LEFT JOIN (
       SELECT book_id, COUNT(*)::int AS lost_copies
       FROM library_book_loans
       WHERE status = 'lost'
       GROUP BY book_id
     ) lost ON lost.book_id = b.id
     ORDER BY b.title, b.author`
  );
}

async function loadLoans(whereClause = '', params = []) {
  return queryAll(
    `SELECT loan.id, loan.status, loan.issued_at, loan.receipt_confirmed_at,
            loan.return_requested_at, loan.return_confirmed_at,
            NULLIF(to_jsonb(loan)->>'lost_at', '')::timestamptz AS lost_at,
            book.title AS book_title, book.author AS book_author,
            teacher.full_name AS teacher_name, issuer.full_name AS issued_by_name,
            confirmer.full_name AS return_confirmed_by_name,
            loss_reporter.full_name AS lost_by_name
     FROM library_book_loans loan
     JOIN library_books book ON book.id = loan.book_id
     JOIN profiles teacher ON teacher.id = loan.teacher_id
     JOIN profiles issuer ON issuer.id = loan.issued_by
     LEFT JOIN profiles confirmer ON confirmer.id = loan.return_confirmed_by
     LEFT JOIN profiles loss_reporter
       ON loss_reporter.id = NULLIF(to_jsonb(loan)->>'lost_by', '')::uuid
     ${whereClause}
     ORDER BY loan.issued_at DESC, loan.id DESC`,
    params
  ).then((loans) => loans.map((loan) => ({
    ...loan,
    status_label: LOAN_STATUS_LABELS[loan.status] || loan.status
  })));
}

router.get(
  '/',
  requireAuth,
  requireRole(...LIBRARY_MANAGERS, 'teacher', 'senior_teacher'),
  measured('library.page.viewed', async (req, res) => {
    const common = {
      title: 'School Library',
      flash_error: req.query.error || null,
      flash_success: req.query.success || null
    };

    if (LIBRARY_MANAGERS.includes(req.session.user.role)) {
      const [books, loans, teachers] = await Promise.all([
        loadBooks(),
        loadLoans(),
        queryAll(
          `SELECT id, full_name, role
           FROM profiles
           WHERE role IN ('teacher', 'senior_teacher') AND status = 'active'
           ORDER BY full_name`
        )
      ]);
      return res.render('library/manage.njk', { ...common, books, loans, teachers, canManage: true });
    }

    const loans = await loadLoans('WHERE loan.teacher_id = $1', [req.session.user.id]);
    return res.render('library/my-loans.njk', { ...common, loans });
  })
);

router.post(
  '/books',
  requireAuth,
  requireRole(...LIBRARY_MANAGERS),
  measured('library.books.created', async (req, res, setOutcome) => {
    const title = String(req.body.title || '').trim();
    const author = String(req.body.author || '').trim() || null;
    const isbn = String(req.body.isbn || '').trim() || null;
    const totalCopies = Number(req.body.total_copies);

    if (!title || title.length > 200 || (author && author.length > 200)
        || (isbn && isbn.length > 40) || !Number.isInteger(totalCopies)
        || totalCopies < 1 || totalCopies > 5000) {
      setOutcome('validation_error');
      return redirectMessage(res, 'error', 'Enter a book title and a whole-number copy count from 1 to 5,000.');
    }

    const userId = req.session.user.id;
    await transaction(async (client) => {
      const result = await client.query(
        `INSERT INTO library_books (title, author, isbn, total_copies, created_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [title, author, isbn, totalCopies, userId]
      );
      await client.query(
        `INSERT INTO audit_log (actor_id, action, table_name, record_id, before_data, after_data)
         VALUES ($1, 'ADD_LIBRARY_BOOK', 'library_books', $2, NULL, $3)`,
        [userId, result.rows[0].id, JSON.stringify({ title, author, isbn, total_copies: totalCopies })]
      );
    });

    setOutcome('success');
    return redirectMessage(res, 'success', 'Book added to the library inventory.');
  })
);

router.post(
  '/issues',
  requireAuth,
  requireRole(...LIBRARY_MANAGERS),
  measured('library.loans.created', async (req, res, setOutcome) => {
    const bookId = String(req.body.book_id || '');
    const teacherId = String(req.body.teacher_id || '');
    if (!isUuid(bookId) || !isUuid(teacherId)) {
      setOutcome('validation_error');
      return redirectMessage(res, 'error', 'Choose a book and an active teacher.');
    }

    const result = await transaction(async (client) => {
      const bookResult = await client.query(
        'SELECT id, title, total_copies FROM library_books WHERE id = $1 FOR UPDATE',
        [bookId]
      );
      if (!bookResult.rowCount) return { outcome: 'not_found' };

      const teacherResult = await client.query(
        `SELECT id FROM profiles
         WHERE id = $1 AND role IN ('teacher', 'senior_teacher') AND status = 'active'`,
        [teacherId]
      );
      if (!teacherResult.rowCount) return { outcome: 'invalid_teacher' };

      const activeResult = await client.query(
        `SELECT COUNT(*)::int AS count
         FROM library_book_loans
         WHERE book_id = $1 AND status IN ('awaiting_receipt', 'issued', 'return_requested')`,
        [bookId]
      );
      if (Number(activeResult.rows[0].count) >= bookResult.rows[0].total_copies) {
        return { outcome: 'unavailable' };
      }

      const loanResult = await client.query(
        `INSERT INTO library_book_loans (book_id, teacher_id, issued_by)
         VALUES ($1, $2, $3)
         RETURNING id`,
        [bookId, teacherId, req.session.user.id]
      );
      await writeAudit(
        client,
        req.session.user.id,
        'ISSUE_LIBRARY_BOOK',
        loanResult.rows[0].id,
        null,
        { book_id: bookId, teacher_id: teacherId, status: 'awaiting_receipt' }
      );
      return { outcome: 'created' };
    });

    if (result.outcome === 'not_found') {
      setOutcome('not_found');
      return redirectMessage(res, 'error', 'That book is no longer in the library inventory.');
    }
    if (result.outcome === 'invalid_teacher') {
      setOutcome('validation_error');
      return redirectMessage(res, 'error', 'Choose an active teacher account.');
    }
    if (result.outcome === 'unavailable') {
      setOutcome('conflict');
      return redirectMessage(res, 'error', 'No copies of that book are currently available.');
    }

    setOutcome('success');
    return redirectMessage(res, 'success', 'Book issued. The teacher can confirm receipt from their Library page.');
  })
);

router.post(
  '/issues/:id/receive',
  requireAuth,
  requireRole('teacher', 'senior_teacher'),
  measured('library.loan.receipt_confirmed', async (req, res, setOutcome) => {
    if (!isUuid(req.params.id)) {
      setOutcome('validation_error');
      return redirectMessage(res, 'error', 'The selected loan is invalid.');
    }

    const updated = await transaction(async (client) => {
      const result = await client.query(
        `UPDATE library_book_loans
         SET status = 'issued', receipt_confirmed_at = NOW()
         WHERE id = $1 AND teacher_id = $2 AND status = 'awaiting_receipt'
         RETURNING id`,
        [req.params.id, req.session.user.id]
      );
      if (!result.rowCount) return false;
      await writeAudit(
        client,
        req.session.user.id,
        'CONFIRM_LIBRARY_BOOK_RECEIPT',
        result.rows[0].id,
        { status: 'awaiting_receipt' },
        { status: 'issued' }
      );
      return true;
    });

    if (!updated) {
      setOutcome('not_found');
      return redirectMessage(res, 'error', 'This loan is not awaiting your receipt.');
    }
    setOutcome('success');
    return redirectMessage(res, 'success', 'Book receipt confirmed.');
  })
);

router.post(
  '/issues/:id/request-return',
  requireAuth,
  requireRole('teacher', 'senior_teacher'),
  measured('library.loan.return_requested', async (req, res, setOutcome) => {
    if (!isUuid(req.params.id)) {
      setOutcome('validation_error');
      return redirectMessage(res, 'error', 'The selected loan is invalid.');
    }

    const updated = await transaction(async (client) => {
      const result = await client.query(
        `UPDATE library_book_loans
         SET status = 'return_requested', return_requested_at = NOW()
         WHERE id = $1 AND teacher_id = $2 AND status = 'issued'
         RETURNING id`,
        [req.params.id, req.session.user.id]
      );
      if (!result.rowCount) return false;
      await writeAudit(
        client,
        req.session.user.id,
        'REQUEST_LIBRARY_BOOK_RETURN',
        result.rows[0].id,
        { status: 'issued' },
        { status: 'return_requested' }
      );
      return true;
    });

    if (!updated) {
      setOutcome('not_found');
      return redirectMessage(res, 'error', 'This loan is not available to request a return.');
    }
    setOutcome('success');
    return redirectMessage(res, 'success', 'Return requested. The Deputy Head Teacher or Senior Teacher will confirm when the book is returned.');
  })
);

router.post(
  '/issues/:id/confirm-return',
  requireAuth,
  requireRole(...LIBRARY_MANAGERS),
  measured('library.loan.return_confirmed', async (req, res, setOutcome) => {
    if (!isUuid(req.params.id)) {
      setOutcome('validation_error');
      return redirectMessage(res, 'error', 'The selected loan is invalid.');
    }

    const updated = await transaction(async (client) => {
      const result = await client.query(
        `UPDATE library_book_loans
         SET status = 'returned', return_confirmed_by = $2, return_confirmed_at = NOW()
         WHERE id = $1 AND status = 'return_requested'
         RETURNING id`,
        [req.params.id, req.session.user.id]
      );
      if (!result.rowCount) return false;
      await writeAudit(
        client,
        req.session.user.id,
        'CONFIRM_LIBRARY_BOOK_RETURN',
        result.rows[0].id,
        { status: 'return_requested' },
        { status: 'returned' }
      );
      return true;
    });

    if (!updated) {
      setOutcome('not_found');
      return redirectMessage(res, 'error', 'This loan is not awaiting return confirmation.');
    }
    setOutcome('success');
    return redirectMessage(res, 'success', 'Book return confirmed and the copy is available again.');
  })
);

router.post(
  '/issues/:id/mark-lost',
  requireAuth,
  requireRole(...LIBRARY_MANAGERS),
  measured('library.loan.marked_lost', async (req, res, setOutcome) => {
    if (!isUuid(req.params.id)) {
      setOutcome('validation_error');
      return redirectMessage(res, 'error', 'The selected loan is invalid.');
    }

    const updated = await transaction(async (client) => {
      const current = await client.query(
        `SELECT id, status FROM library_book_loans
         WHERE id = $1 AND status IN ('awaiting_receipt', 'issued', 'return_requested')
         FOR UPDATE`,
        [req.params.id]
      );
      if (!current.rowCount) return false;
      const result = await client.query(
        `UPDATE library_book_loans
         SET status = 'lost', lost_at = NOW(), lost_by = $2
         WHERE id = $1
         RETURNING id`,
        [req.params.id, req.session.user.id]
      );
      if (!result.rowCount) return false;
      await writeAudit(
        client,
        req.session.user.id,
        'MARK_LIBRARY_BOOK_LOST',
        result.rows[0].id,
        { status: current.rows[0].status },
        { status: 'lost' }
      );
      return true;
    });

    if (!updated) {
      setOutcome('not_found');
      return redirectMessage(res, 'error', 'This loan is no longer active and cannot be marked lost.');
    }
    setOutcome('success');
    return redirectMessage(res, 'success', 'The book loss was recorded in the library inventory.');
  })
);

module.exports = router;
