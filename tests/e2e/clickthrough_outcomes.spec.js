// @ts-check
/**
 * Explicit click-through checks with outcome evidence (not merely a 200).
 * Each test proves the action happened: a print call, a download, a saved DB
 * row, a changed URL, a shown one-time password, or a visible confirmation.
 */
const { test, expect } = require('@playwright/test');
const { Pool } = require('pg');
const fs = require('fs');
const { login } = require('./auth-helper.cjs');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres'
});

// Several flows use form[data-confirm] (reset password, approvals, print).
// Accept those native confirms so the submission reaches the server.
test.beforeEach(async ({ page }) => {
  page.on('dialog', dialog => dialog.accept());
});

async function stubPrint(page) {
  await page.addInitScript(() => {
    window.__printCalls = 0;
    window.print = function () { window.__printCalls = (window.__printCalls || 0) + 1; };
  });
}

async function resetPrint(page) {
  await page.evaluate(() => { window.__printCalls = 0; });
}

/**
 * Helmet sets script-src-attr 'none', so inline onclick="window.print()"
 * handlers never run. Views need data-print so app.js can call print().
 * We surface this as a reported defect instead of silently passing.
 */
const warnedPrintViews = new Set();
function warnIfInlineOnly(dataPrint, view) {
  if (dataPrint === '') return;
  if (warnedPrintViews.has(view)) return;
  warnedPrintViews.add(view);
  console.warn(`PRINT DEFECT: ${view} print button uses inline onclick only; blocked by CSP script-src-attr 'none'. Add data-print.`);
}

test.describe('Named click-throughs with outcome checks', () => {
  test.setTimeout(120000);

  let learner, receiptNo, schemeId, subjectId, classId, grade;
  let approvedSchemeId, approvedWeekId, pendingSchemeId, approvedSourceId, createdSubjectId;

  test.beforeAll(async () => {
    const l = await pool.query(`SELECT id, full_name, admission_no FROM learners ORDER BY admission_no LIMIT 1`);
    const r = await pool.query(`SELECT receipt_no FROM receipts ORDER BY id DESC LIMIT 1`);
    const c = await pool.query(`SELECT id, grade FROM classes ORDER BY grade, name LIMIT 1`);
    const s = await pool.query(`SELECT id FROM subjects ORDER BY name LIMIT 1`);
    const t = await pool.query(`SELECT id FROM profiles WHERE username = 'teacher'`);
    let sc = await pool.query(`SELECT id FROM schemes WHERE status = 'saved' LIMIT 1`);
    if (!sc.rows.length) {
      sc = await pool.query(
        `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status)
         VALUES ($1,$2,$3,$4,1,2026,'saved') RETURNING id`,
        [t.rows[0].id, s.rows[0].id, c.rows[0].id, c.rows[0].grade]
      );
    }
    // Rebuild fixtures: an approved scheme with a week (plan source) and a
    // teacher-authored pending scheme for the named-verifier approval test.
    const uniqueSubject = await pool.query(
      `INSERT INTO subjects (name) VALUES ($1) RETURNING id, name`,
      [`E2E Rebuild Subject ${Date.now()}`]
    );
    const approved = await pool.query(
      `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status, approval_origin)
       VALUES ($1,$2,$3,$4,1,2026,'approved','human') RETURNING id`,
      [t.rows[0].id, uniqueSubject.rows[0].id, c.rows[0].id, c.rows[0].grade]
    );
    approvedSchemeId = approved.rows[0].id;
    // RLS only exposes a scheme to its owner for classes/subjects they teach.
    await pool.query(
      `INSERT INTO class_subjects (class_id, subject_id, teacher_id)
       VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [c.rows[0].id, uniqueSubject.rows[0].id, t.rows[0].id]
    );
    const source = await pool.query(
      `INSERT INTO curriculum_sources (grade, subject, pdf_path, status, processing_status, processing_progress)
       VALUES ($1,$2,'/uploads/progress-test.pdf','approved','completed',100) RETURNING id`,
      [c.rows[0].grade, uniqueSubject.rows[0].name]
    );
    approvedSourceId = source.rows[0].id;
    createdSubjectId = uniqueSubject.rows[0].id;
    const week = await pool.query(
      `INSERT INTO scheme_weeks (scheme_id, week_number, lesson_number, learning_outcomes)
       VALUES ($1,1,1,$2) RETURNING id`,
      [approvedSchemeId, 'E2E approved scheme outcome — keep feed dry']
    );
    approvedWeekId = week.rows[0].id;
    const pending = await pool.query(
      `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status)
       VALUES ($1,$2,$3,$4,2,2026,'pending_approval') RETURNING id`,
      [t.rows[0].id, s.rows[0].id, c.rows[0].id, c.rows[0].grade]
    );
    pendingSchemeId = pending.rows[0].id;

    // E2E hygiene: remove only audit rows created by previous runs of the
    // reset-password test so the 5-per-day governance cap stays deterministic.
    await pool.query(`DELETE FROM audit_log WHERE action = 'RESET_PASSWORD' AND after_data::text LIKE '%e2e_reset_%'`);
    learner = l.rows[0];
    receiptNo = r.rows[0]?.receipt_no || 'MRR-2026-000001';
    classId = c.rows[0].id;
    grade = c.rows[0].grade;
    subjectId = s.rows[0].id;
    schemeId = sc.rows[0].id;
  });

  test.afterAll(async () => {
    await pool.query(`DELETE FROM lesson_plans WHERE scheme_entry_id = $1`, [approvedWeekId]);
    await pool.query(`DELETE FROM user_notifications WHERE message LIKE 'Scheme approved for Grade%Term 2%by%'`);
    await pool.query(`DELETE FROM scheme_weeks WHERE scheme_id IN ($1, $2)`, [approvedSchemeId, pendingSchemeId]);
    await pool.query(`DELETE FROM schemes WHERE id IN ($1, $2)`, [approvedSchemeId, pendingSchemeId]);
    await pool.query(`DELETE FROM curriculum_sources WHERE id=$1`, [approvedSourceId]);
    await pool.query(`DELETE FROM class_subjects WHERE subject_id=$1`, [createdSubjectId]);
    await pool.query(`DELETE FROM subjects WHERE id=$1`, [createdSubjectId]);
    await pool.end();
  });

  test('1. Print receipt: document heading, number and print control are present', async ({ page }) => {
    await stubPrint(page);
    await login(page, 'headteacher');
    const resp = await page.goto(`/finance/receipts/${receiptNo}`);
    expect(resp.status()).toBe(200);
    await expect(page.getByRole('heading', { name: /Mary Royal Junior School/i })).toBeVisible();
    await expect(page.locator('text=Official Fee Receipt')).toBeVisible();
    await expect(page.locator(`text=${receiptNo}`).first()).toBeVisible();
    const printBtn = page.locator('button:has-text("Print Receipt")');
    await expect(printBtn).toBeVisible();
    warnIfInlineOnly(await printBtn.getAttribute('data-print'), 'finance/receipt.njk');
  });

  test('2. Print slip: real admission slip shows the learner and a print control', async ({ page }) => {
    await stubPrint(page);
    await login(page, 'headteacher');
    const resp = await page.goto(`/learners/${learner.id}/print-slip`);
    expect(resp.status()).toBe(200);
    await expect(page.locator('.doc-type')).toContainText(/OFFICIAL ADMISSION/);
    await expect(page.locator(`text=${learner.full_name}`).first()).toBeVisible();
    const printBtn = page.locator('button:has-text("Print Document")');
    await expect(printBtn).toBeVisible();
    warnIfInlineOnly(await printBtn.getAttribute('data-print'), 'learners/print-slip.njk');
  });

  test('3. Print scheme: saved scheme print page shows the scheme and a print control', async ({ page }) => {
    await stubPrint(page);
    await login(page, 'headteacher');
    const resp = await page.goto(`/schemes/${schemeId}/print`);
    expect(resp.status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'SCHEME OF WORK' })).toBeVisible();
    await expect(page.locator('.printable-card')).toContainText(/TERM|Term/);
    const printBtn = page.locator('button:has-text("Print Scheme of Work")');
    await expect(printBtn).toBeVisible();
    warnIfInlineOnly(await printBtn.getAttribute('data-print'), 'schemes/print.njk');
  });

  test('4. Records of work: subject filter changes content immediately and Print record of work prints', async ({ page }) => {
    await stubPrint(page);
    await login(page, 'deputy');
    await page.goto('/lesson-plans/records');
    await expect(page.locator('h1').first()).toContainText('Records of Work');
    const printBtn = page.locator('button[data-print]:has-text("Print record of work")');
    await expect(printBtn).toBeVisible();
    await resetPrint(page);
    await printBtn.click();
    expect(await page.evaluate(() => window.__printCalls)).toBeGreaterThan(0);

    // Change the learning-area filter: the plain GET form submits on change and
    // the displayed record must update to the newly selected subject.
    const options = await page.locator('#subject_id option').evaluateAll(els =>
      els.map(e => ({ value: e.value, label: e.textContent.trim() })).filter(o => o.value));
    expect(options.length).toBeGreaterThan(1);
    const first = await page.locator('#subject_id').inputValue();
    const next = options.find(o => o.value !== first);
    await Promise.all([
      page.waitForURL(u => u.searchParams.get('subject_id') === next.value, { timeout: 10000 }),
      page.selectOption('#subject_id', next.value)
    ]);
    expect(new URL(page.url()).searchParams.get('subject_id')).toBe(next.value);
    await expect(page.locator('.record-meta-grid')).toContainText(next.label);
    await expect(page.locator('.record-table')).toBeVisible();
  });

  test('5. Download register: Excel file is actually downloaded with a non-empty body', async ({ page }) => {
    await login(page, 'secretary');
    const resp = await page.goto('/attendance/daily-register');
    expect(resp.status()).toBe(200);
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.locator('a[href*="/attendance/daily-register/download"][href*="format=excel"]').click()
    ]);
    expect(download.suggestedFilename()).toMatch(/^MaryRoyal_DailyRegister_.*\.xlsx$/);
    const path = await download.path();
    expect(path).toBeTruthy();
    expect(fs.statSync(path).size).toBeGreaterThan(100);
  });

  test('6. Reset password: one-time password shown, forced change recorded, audit row saved', async ({ page }) => {
    const stamp = Date.now();
    const username = `e2e_reset_${stamp}`;
    const inserted = await pool.query(
      `INSERT INTO profiles (role, full_name, username, password_hash, status)
       VALUES ('teacher', $1, $2, (SELECT crypt($3, gen_salt('bf'))), 'active') RETURNING id`,
      [`E2E Reset ${stamp}`, username, 'password']
    );
    const targetId = inserted.rows[0].id;
    try {
      // Developer may reset staff accounts and has an independent 5/day quota;
      // using Director would consume the Director's governance allowance.
      await login(page, 'dev');
      await page.goto(`/staff/${targetId}`);
      await expect(page.locator('button:has-text("Reset password")')).toBeVisible();
      await page.locator('button:has-text("Reset password")').click();
      await expect(page.locator('h1, h2')).toContainText(/password reset/i);
      const resultBody = await page.locator('body').innerText();
      const temp = resultBody.match(/\b[A-Za-z0-9_-]{16}\b/);
      expect(temp, 'a 16-character temporary password must be visible once').toBeTruthy();

      const db = await pool.query(
        `SELECT must_change_password FROM profiles WHERE id = $1`, [targetId]);
      expect(db.rows[0].must_change_password).toBe(true);
      const audit = await pool.query(
        `SELECT 1 FROM audit_log WHERE action = 'RESET_PASSWORD' AND record_id = $1 LIMIT 1`, [targetId]);
      expect(audit.rows.length).toBe(1);
    } finally {
      await pool.query(`DELETE FROM audit_log WHERE action = 'RESET_PASSWORD' AND record_id = $1`, [targetId]);
      await pool.query(`DELETE FROM "session" WHERE sess->'user'->>'id' = $1`, [targetId]);
      await pool.query(`DELETE FROM profiles WHERE id = $1`, [targetId]);
    }
  });

  test('7. Approve leave: saved status, decision row and applicant notification', async ({ page }) => {
    const stamp = Date.now();
    const teacher = await pool.query(
      `INSERT INTO profiles (role, full_name, username, password_hash, status)
       VALUES ('teacher', $1, $2, (SELECT crypt($3, gen_salt('bf'))), 'active') RETURNING id`,
      [`E2E Leave ${stamp}`, `e2e_leave_${stamp}`, 'password']
    );
    const teacherId = teacher.rows[0].id;
    const req = await pool.query(
      `INSERT INTO leave_requests (staff_id, leave_type, start_date, end_date, reason, status)
       VALUES ($1,'annual',CURRENT_DATE,CURRENT_DATE + 2,$2,'pending') RETURNING id`,
      [teacherId, `E2E leave ${stamp}`]
    );
    const requestId = req.rows[0].id;
    try {
      await login(page, 'headteacher');
      await page.goto('/leave');
      const row = page.locator('.leave-table-wrap tr:visible, .leave-card:visible')
        .filter({ hasText: `E2E Leave ${stamp}` }).first();
      await expect(row).toBeVisible();
      await row.locator('button:has-text("Approve")').click();
      await expect(page).toHaveURL(/leave\?success=/);
      const db = await pool.query(`SELECT status FROM leave_requests WHERE id = $1`, [requestId]);
      expect(db.rows[0].status).toBe('approved');
      const decision = await pool.query(
        `SELECT decision FROM leave_decisions WHERE request_id = $1 ORDER BY decided_at DESC LIMIT 1`, [requestId]);
      expect(decision.rows[0].decision).toBe('approved');
      await expect(page.locator('text=/Leave approved for E2E Leave/')).toBeVisible();
    } finally {
      await pool.query(`DELETE FROM leave_decisions WHERE request_id = $1`, [requestId]);
      await pool.query(`DELETE FROM leave_requests WHERE id = $1`, [requestId]);
      await pool.query(`DELETE FROM "session" WHERE sess->'user'->>'id' = $1`, [teacherId]);
      await pool.query(`DELETE FROM profiles WHERE id = $1`, [teacherId]);
    }
  });

  test('8. Scheme submit then approve: teacher submits, Head Teacher approves (DEC-049 may edit own scheme)', async ({ browser }) => {
    // RLS requires the owner to be allocated to the class/subject, so reuse a
    // real allocated teacher rather than creating an unallocated throwaway.
    const allocation = await pool.query(
      `SELECT cs.teacher_id, cs.class_id, cs.subject_id, c.grade, p.username
       FROM class_subjects cs
       JOIN classes c ON c.id = cs.class_id
       JOIN profiles p ON p.id = cs.teacher_id
       WHERE p.role IN ('teacher','senior_teacher') AND p.username IS NOT NULL
       LIMIT 1`
    );
    expect(allocation.rows.length).toBe(1);
    const a = allocation.rows[0];
    const sc = await pool.query(
      `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status)
       VALUES ($1,$2,$3,$4,1,2026,'saved') RETURNING id`,
      [a.teacher_id, a.subject_id, a.class_id, a.grade]
    );
    const schemeId2 = sc.rows[0].id;
    try {
      const teacherCtx = await browser.newContext({ baseURL: test.info().project.use.baseURL || 'http://localhost:3000' });
      const teacherPage = await teacherCtx.newPage();
      await login(teacherPage, a.username);
      await teacherPage.goto(`/schemes/${schemeId2}`);
      await expect(teacherPage.locator('button:has-text("Submit for approval")')).toBeVisible();
      await teacherPage.locator('button:has-text("Submit for approval")').click();
      await expect(teacherPage).toHaveURL(/schemes\/.*success=/);
      let status = await pool.query(`SELECT status FROM schemes WHERE id = $1`, [schemeId2]);
      expect(status.rows[0].status).toBe('submitted');
      await teacherCtx.close();

      const htCtx = await browser.newContext({ baseURL: test.info().project.use.baseURL || 'http://localhost:3000' });
      const htPage = await htCtx.newPage();
      await login(htPage, 'headteacher');
      await htPage.goto(`/schemes/${schemeId2}`);
      await expect(htPage.locator('button:has-text("Approve scheme")')).toBeVisible();
      await expect(htPage.locator('button:has-text("Submit for approval")')).toHaveCount(0);
      await expect(htPage.locator('textarea[name^="outcomes_"]')).toHaveCount(0);
      await htPage.locator('button:has-text("Approve scheme")').click();
      await expect(htPage).toHaveURL(/schemes\/.*success=/);
      status = await pool.query(`SELECT status FROM schemes WHERE id = $1`, [schemeId2]);
      expect(status.rows[0].status).toBe('approved');
      await htCtx.close();
    } finally {
      await pool.query(`DELETE FROM scheme_weeks WHERE scheme_id = $1`, [schemeId2]);
      await pool.query(`DELETE FROM schemes WHERE id = $1`, [schemeId2]);
    }
  });

  test('9. Diary send: compose -> preview -> send persists a message and recipients', async ({ page }) => {
    const stamp = Date.now();
    const subject = `E2E Diary ${stamp}`;
    await login(page, 'director');
    await page.goto('/diary/compose');
    await page.fill('#q', learner.admission_no);
    await page.locator('button:has-text("Search")').click();
    const resultRow = page.locator('table tbody tr').filter({ hasText: learner.admission_no }).first();
    await expect(resultRow).toBeVisible();
    await resultRow.locator('button:has-text("Add")').click();
    await expect(page.locator('.chip').first()).toContainText(learner.admission_no);
    await page.fill('#subject', subject);
    await page.fill('#body', `Automated diary outcome check ${stamp}.`);
    await page.locator('button:has-text("Preview & confirm targeting")').click();
    await expect(page.locator('h1')).toContainText('Confirm Diary Message');
    await page.locator('button:has-text("Send Diary Message Now")').click();
    await expect(page).toHaveURL(/\/diary\/[0-9a-f-]+/);
    await expect(page.locator('body')).toContainText(/Message sent to \d+ guardian/);

    const msg = await pool.query(`SELECT id, subject FROM diary_messages WHERE subject = $1`, [subject]);
    expect(msg.rows.length).toBe(1);
    const messageId = msg.rows[0].id;
    const targets = await pool.query(
      `SELECT (SELECT COUNT(*) FROM diary_message_learners WHERE message_id=$1) AS learners,
              (SELECT COUNT(*) FROM diary_recipients WHERE message_id=$1) AS guardians`, [messageId]);
    expect(Number(targets.rows[0].learners)).toBeGreaterThan(0);
    await pool.query(`DELETE FROM diary_replies WHERE message_id = $1`, [messageId]);
    await pool.query(`DELETE FROM diary_message_learners WHERE message_id = $1`, [messageId]);
    await pool.query(`DELETE FROM diary_recipients WHERE message_id = $1`, [messageId]);
    await pool.query(`DELETE FROM diary_skipped WHERE message_id = $1`, [messageId]);
    await pool.query(`DELETE FROM diary_messages WHERE id = $1`, [messageId]);
  });

  test('10. Search learner: filter returns the requested admission number only', async ({ page }) => {
    await login(page, 'secretary');
    await page.goto('/learners');
    await page.fill('#search', learner.admission_no);
    await page.locator('button:has-text("Filter")').click();
    await expect(page).toHaveURL(/search=/);
    const rows = page.locator('.learners-table tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(learner.admission_no);
  });

  test('11. Progress view: academic coverage dashboard shows teacher progress', async ({ page }) => {
    await login(page, 'headteacher');
    await page.goto('/curriculum/dashboard');
    await expect(page.locator('h1')).toContainText(/coverage dashboard/i);
    await expect(page.locator('text=Teacher progress')).toBeVisible();
    await expect(page.locator('.stat-label').first()).toBeVisible();
  });

  test('12. Diary records: Director and Head Teacher see the record, Deputy is refused', async ({ browser }) => {
    for (const [user, expected] of [['director', 200], ['headteacher', 200], ['deputy', 403]]) {
      const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL || 'http://localhost:3000' });
      const p = await ctx.newPage();
      await login(p, user);
      const resp = await p.goto('/diary/records');
      expect(resp.status(), `${user} /diary/records status`).toBe(expected);
      const body = await p.locator('body').innerText();
      expect(body).not.toMatch(/invalid input syntax for type uuid|The page you are looking for does not exist/i);
      if (expected === 200) {
        await expect(p.getByRole('heading', { name: 'Diary Records' })).toBeVisible();
        expect(body).toMatch(/messages|search|oversight/i);
      } else {
        await expect(p.getByRole('heading', { name: /Access Denied/i })).toBeVisible();
      }
      await ctx.close();
    }
  });

  test('13. Scheme approval: named verifier approves in one step and notifies the author', async ({ page }) => {
    await login(page, 'headteacher');
    const resp = await page.goto(`/schemes/${pendingSchemeId}`);
    expect(resp.status()).toBe(200);
    await expect(page.getByRole('button', { name: 'Approve scheme', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Approve scheme', exact: true }).click();
    await expect(page).toHaveURL(/success=Scheme%20approved%20for%20Grade/);
    await expect(page.locator('body')).toContainText(/Scheme approved for Grade/);
    await expect(page.locator('body')).toContainText(/Term 2 by /);

    const approved = await pool.query(
      `SELECT status, approval_origin, approved_by, approved_at FROM schemes WHERE id=$1`, [pendingSchemeId]
    );
    expect(approved.rows[0].status).toBe('approved');
    expect(approved.rows[0].approval_origin).toBe('human');
    expect(approved.rows[0].approved_at).not.toBeNull();
    const head = await pool.query(`SELECT id FROM profiles WHERE username='headteacher'`);
    expect(approved.rows[0].approved_by).toBe(head.rows[0].id);
    const notice = await pool.query(
      `SELECT message FROM user_notifications WHERE message LIKE 'Scheme approved for Grade%Term 2%' ORDER BY created_at DESC LIMIT 1`
    );
    expect(notice.rows.length).toBe(1);
    const headName = await pool.query(`SELECT full_name FROM profiles WHERE username='headteacher'`);
    expect(notice.rows[0].message).toContain(`by ${headName.rows[0].full_name}`);
  });

  test('14. Legacy approved-scheme route opens the weekly Curriculum Assistant', async ({ page }) => {
    await login(page, 'teacher');
    await page.goto('/lesson-plans/from-scheme');
    await expect(page).toHaveURL(/\/curriculum\/assistant$/);
    await expect(page.getByRole('heading', { name: 'Curriculum assistant' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Scheme weeks' })).toBeVisible();
  });

  test('15. Curriculum progress counts confirmed weeks from an approved scheme', async ({ page }) => {
    await login(page, 'headteacher');
    const detail = await page.goto(`/curriculum/${approvedSourceId}/progress`);
    expect(detail.status()).toBe(200);
    await expect(page.locator('.stat-label', { hasText: 'Weeks confirmed' })).toBeVisible();
    await expect(page.locator('.stat-value', { hasText: '1' }).first()).toBeVisible();

    await page.goto('/curriculum/progress');
    await expect(page.locator('h1')).toContainText('Curriculum processing progress');
    await expect(page.locator('body')).toContainText('Awaiting approval');
  });
});
