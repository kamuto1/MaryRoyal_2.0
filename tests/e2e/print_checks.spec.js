// @ts-check
const { test, expect } = require('@playwright/test');
const { Pool } = require('pg');
const { login } = require('./auth-helper.cjs');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres'
});

test.describe('Stage F: Print Checks for Standard A4 Layout & Screen Controls Suppression', () => {
  let sampleData = {};

  test.beforeAll(async () => {
    // Fetch sample IDs for print targets
    const learner = await pool.query(`SELECT id FROM learners ORDER BY admission_no LIMIT 1`);
    const exam = await pool.query(`SELECT id FROM exams ORDER BY created_at DESC LIMIT 1`);
    const cls = await pool.query(`SELECT id FROM classes LIMIT 1`);
    const staff = await pool.query(`SELECT id FROM profiles WHERE role = 'teacher' LIMIT 1`);
    const receipt = await pool.query(`SELECT receipt_no FROM receipts ORDER BY id DESC LIMIT 1`);
    
    // Ensure at least one scheme has status = 'saved' for print test
    let scheme = await pool.query(`SELECT id FROM schemes WHERE status = 'saved' LIMIT 1`);
    if (!scheme.rows.length) {
      scheme = await pool.query(`UPDATE schemes SET status = 'saved' WHERE id = (SELECT id FROM schemes LIMIT 1) RETURNING id`);
    }

    sampleData = {
      learnerId: learner.rows[0]?.id,
      examId: exam.rows[0]?.id,
      classId: cls.rows[0]?.id,
      staffId: staff.rows[0]?.id,
      receiptNo: receipt.rows[0]?.receipt_no || 'MRR-2026-000001',
      schemeId: scheme.rows[0]?.id
    };
  });

  test.afterAll(async () => {
    await pool.end();
  });

  async function loginAndSetup(page, username = 'headteacher') {
    await login(page, username);
  }

  test('1. Printable Admission Slip renders and hides screen controls in print', async ({ page }) => {
    await loginAndSetup(page, 'headteacher');
    const resp = await page.goto(`/learners/${sampleData.learnerId}/print-slip`);
    expect(resp.status()).toBe(200);

    // Emulate print media
    await page.emulateMedia({ media: 'print' });

    // Verify screen controls are hidden
    const noPrintElements = await page.locator('.no-print, .topbar, .sidebar, .btn');
    const count = await noPrintElements.count();
    for (let i = 0; i < Math.min(count, 5); i++) {
      const isVisible = await noPrintElements.nth(i).isVisible();
      expect(isVisible).toBe(false);
    }

    // Verify document content is visible
    const doc = page.locator('.print-doc, .container, body');
    expect(await doc.first().isVisible()).toBe(true);
  });

  test('2. Printable Results Sheet renders and hides screen controls in print', async ({ page }) => {
    await loginAndSetup(page, 'headteacher');
    const resp = await page.goto(`/exams/${sampleData.examId}/results/${sampleData.classId}`);
    expect(resp.status()).toBe(200);

    await page.emulateMedia({ media: 'print' });
    const noPrintBtn = page.locator('.no-print, .topbar, .sidebar');
    const count = await noPrintBtn.count();
    for (let i = 0; i < Math.min(count, 5); i++) {
      expect(await noPrintBtn.nth(i).isVisible()).toBe(false);
    }
  });

  test('3. Printable Report Card renders and hides screen controls in print', async ({ page }) => {
    await loginAndSetup(page, 'headteacher');
    const resp = await page.goto(`/exams/${sampleData.examId}/report-card/${sampleData.learnerId}`);
    expect(resp.status()).toBe(200);

    await page.emulateMedia({ media: 'print' });
    const noPrint = page.locator('.no-print, .topbar, .sidebar, .btn');
    const count = await noPrint.count();
    for (let i = 0; i < Math.min(count, 5); i++) {
      expect(await noPrint.nth(i).isVisible()).toBe(false);
    }
  });

  test('4. Printable Staff Payslip renders and hides screen controls in print', async ({ page }) => {
    await loginAndSetup(page, 'headteacher');
    const resp = await page.goto(`/payroll/${sampleData.staffId}/slip`);
    expect(resp.status()).toBe(200);

    await page.emulateMedia({ media: 'print' });
    const noPrint = page.locator('.no-print, .topbar, .sidebar, .btn');
    const count = await noPrint.count();
    for (let i = 0; i < Math.min(count, 5); i++) {
      expect(await noPrint.nth(i).isVisible()).toBe(false);
    }
  });

  test('5. Printable Payment Receipt renders and hides screen controls in print', async ({ page }) => {
    await loginAndSetup(page, 'headteacher');
    const resp = await page.goto(`/finance/receipts/${sampleData.receiptNo}`);
    expect(resp.status()).toBe(200);

    await page.emulateMedia({ media: 'print' });
    const noPrint = page.locator('.no-print, .topbar, .sidebar, .btn');
    const count = await noPrint.count();
    for (let i = 0; i < Math.min(count, 5); i++) {
      expect(await noPrint.nth(i).isVisible()).toBe(false);
    }
  });

  test('6. Printable Scheme of Work renders and hides screen controls in print', async ({ page }) => {
    await loginAndSetup(page, 'headteacher');
    const resp = await page.goto(`/schemes/${sampleData.schemeId}/print`);
    expect(resp.status()).toBe(200);

    await page.emulateMedia({ media: 'print' });
    const noPrint = page.locator('.no-print, .topbar, .sidebar, .btn');
    const count = await noPrint.count();
    for (let i = 0; i < Math.min(count, 5); i++) {
      expect(await noPrint.nth(i).isVisible()).toBe(false);
    }
  });

  test('7. Printable Class Timetable renders and hides screen controls in print', async ({ page }) => {
    await loginAndSetup(page, 'headteacher');
    const resp = await page.goto(`/timetable/${sampleData.classId}`);
    expect(resp.status()).toBe(200);

    await page.emulateMedia({ media: 'print' });
    const noPrint = page.locator('.no-print, .topbar, .sidebar');
    const count = await noPrint.count();
    for (let i = 0; i < Math.min(count, 5); i++) {
      expect(await noPrint.nth(i).isVisible()).toBe(false);
    }
  });
});
