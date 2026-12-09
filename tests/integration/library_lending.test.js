import { afterAll, describe, expect, it } from 'vitest';
import { authenticateTestUser } from './auth-helper.js';
import { authQuery, authQueryOne } from '../../src/db/connection';

const BOOK_TITLE = `Library workflow fixture ${Date.now()}`;
let bookId = null;

afterAll(async () => {
  const book = bookId
    ? { id: bookId }
    : await authQueryOne('SELECT id FROM library_books WHERE title = $1', [BOOK_TITLE]);
  if (!book) return;

  const loans = await authQuery('SELECT id FROM library_book_loans WHERE book_id = $1', [book.id]);
  const loanIds = loans.rows.map((row) => row.id);
  if (loanIds.length) {
    await authQuery(
      `DELETE FROM audit_log
       WHERE table_name = 'library_book_loans' AND record_id = ANY($1::uuid[])`,
      [loanIds]
    );
    await authQuery('DELETE FROM library_book_loans WHERE book_id = $1', [book.id]);
  }
  await authQuery(
    `DELETE FROM audit_log WHERE table_name = 'library_books' AND record_id = $1`,
    [book.id]
  );
  await authQuery('DELETE FROM library_books WHERE id = $1', [book.id]);
});

describe('Library lending workflow', () => {
  it('limits issues to available stock and completes teacher receipt and deputy return confirmation', async () => {
    const deputy = await authenticateTestUser('deputy');
    const teacher = await authenticateTestUser('teacher');
    const otherTeacher = await authenticateTestUser('seniorteacher');
    const teacherProfile = await authQueryOne(
      `SELECT id, full_name, role FROM profiles WHERE username = 'teacher'`
    );
    const otherTeacherProfile = await authQueryOne(
      `SELECT id FROM profiles WHERE username = 'seniorteacher'`
    );

    const deputyLibrary = await deputy.get('/library');
    expect(deputyLibrary.status).toBe(200);
    expect(deputyLibrary.text).toContain('list="issue-teacher-options"');
    expect(deputyLibrary.text).toContain(`data-teacher-id="${teacherProfile.id}"`);
    expect((await teacher.get('/library')).status).toBe(200);

    const createdBook = await deputy.post('/library/books').type('form').send({
      title: BOOK_TITLE,
      author: 'Workflow Test Author',
      total_copies: '1'
    });
    expect(createdBook.status).toBe(302);
    const book = await authQueryOne(
      'SELECT id, total_copies FROM library_books WHERE title = $1',
      [BOOK_TITLE]
    );
    expect(book.total_copies).toBe(1);
    bookId = book.id;

    const issued = await deputy.post('/library/issues').type('form').send({
      book_id: book.id,
      teacher_id: teacherProfile.id
    });
    expect(issued.status).toBe(302);
    let loan = await authQueryOne(
      'SELECT id, status FROM library_book_loans WHERE book_id = $1',
      [book.id]
    );
    expect(loan.status).toBe('awaiting_receipt');

    const teacherDashboard = await teacher.get('/dashboard');
    expect(teacherDashboard.status).toBe(200);
    expect(teacherDashboard.text).toContain('Workspace shortcuts');
    expect(teacherDashboard.text).toContain('Today and this week');
    expect(teacherDashboard.text).toMatch(/data-notification-badge="library"[^>]*>1<\/span>/);

    const otherTeacherPage = await otherTeacher.get('/library');
    expect(otherTeacherPage.status).toBe(200);
    expect(otherTeacherPage.text).not.toContain(BOOK_TITLE);
    const otherTeacherAttempt = await otherTeacher.post(`/library/issues/${loan.id}/receive`).type('form').send({});
    expect(otherTeacherAttempt.status).toBe(302);
    expect((await authQueryOne(
      'SELECT status FROM library_book_loans WHERE id = $1',
      [loan.id]
    )).status).toBe('awaiting_receipt');

    const overIssue = await deputy.post('/library/issues').type('form').send({
      book_id: book.id,
      teacher_id: otherTeacherProfile.id
    });
    expect(overIssue.status).toBe(302);
    expect(overIssue.headers.location).toContain('error=');
    expect((await authQuery(
      'SELECT id FROM library_book_loans WHERE book_id = $1',
      [book.id]
    )).rows).toHaveLength(1);

    const receipt = await teacher.post(`/library/issues/${loan.id}/receive`).type('form').send({});
    expect(receipt.status).toBe(302);
    expect((await authQueryOne(
      'SELECT status FROM library_book_loans WHERE id = $1',
      [loan.id]
    )).status).toBe('issued');
    const receivedDashboard = await teacher.get('/dashboard');
    expect(receivedDashboard.status).toBe(200);
    expect(receivedDashboard.text).toMatch(/data-notification-badge="library"[^>]*hidden/);

    const returnRequest = await teacher.post(`/library/issues/${loan.id}/request-return`).type('form').send({});
    expect(returnRequest.status).toBe(302);
    expect((await authQueryOne(
      'SELECT status FROM library_book_loans WHERE id = $1',
      [loan.id]
    )).status).toBe('return_requested');

    const returnConfirmation = await deputy.post(`/library/issues/${loan.id}/confirm-return`).type('form').send({});
    expect(returnConfirmation.status).toBe(302);
    loan = await authQueryOne(
      'SELECT status, return_confirmed_by FROM library_book_loans WHERE id = $1',
      [loan.id]
    );
    expect(loan.status).toBe('returned');
    expect(String(loan.return_confirmed_by)).toBe(String((await authQueryOne(
      `SELECT id FROM profiles WHERE username = 'deputy'`
    )).id));

    const director = await authenticateTestUser('director');
    const directorInventory = await director.get('/library');
    expect(directorInventory.status, directorInventory.text).toBe(200);
    expect(directorInventory.text).toContain(BOOK_TITLE);
    expect(directorInventory.text).toContain('Book loans and loss history');

    expect((await deputy.post('/library/issues').type('form').send({
      book_id: book.id,
      teacher_id: teacherProfile.id
    })).status).toBe(302);
    const activeLoan = await authQueryOne(
      'SELECT id FROM library_book_loans WHERE book_id = $1 AND status = $2 ORDER BY issued_at DESC LIMIT 1',
      [book.id, 'awaiting_receipt']
    );
    expect(activeLoan).toBeTruthy();
    expect((await director.post(`/library/issues/${activeLoan.id}/mark-lost`).type('form').send({})).status).toBe(302);
    const lostLoan = await authQueryOne(
      `SELECT loan.status, reporter.username AS lost_by, reporter.full_name AS lost_by_name
       FROM library_book_loans loan JOIN profiles reporter ON reporter.id = loan.lost_by
       WHERE loan.id = $1`,
      [activeLoan.id]
    );
    expect(lostLoan).toMatchObject({ status: 'lost', lost_by: 'director' });

    const managerView = await deputy.get('/library');
    expect(managerView.status).toBe(200);
    expect(managerView.text).toContain(BOOK_TITLE);
    expect(managerView.text).toContain('Return confirmed');
    expect(managerView.text).toContain('Reported lost');
    expect(managerView.text).toContain(`Recorded by ${lostLoan.lost_by_name}`);
    expect((await teacher.get('/library')).text).toContain('Returned');
    expect((await teacher.get('/library')).text).toContain('Reported lost');
    expect((await teacher.post('/library/books').type('form').send({ title: 'Forbidden', total_copies: '1' })).status).toBe(403);
  });
});
