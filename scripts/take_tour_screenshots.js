const { chromium } = require('playwright');
const path = require('path');
const { pool } = require('../src/db/connection');

const ARTIFACT_DIR = 'C:\\Users\\spectre\\.gemini\\antigravity\\brain\\3fa24fd6-4046-410b-adfb-613ff7d49422';
const BASE_URL = 'http://localhost:3000';

async function capture() {
  const browser = await chromium.launch({ headless: true });

  // Get test IDs
  const sampleClass = (await pool.query(`SELECT id FROM classes LIMIT 1`)).rows[0];
  const classId = sampleClass ? sampleClass.id : '';

  const sampleLearner = (await pool.query(`SELECT id FROM learners ORDER BY admission_no LIMIT 1`)).rows[0];
  const learnerId = sampleLearner ? sampleLearner.id : '';

  const sampleExam = (await pool.query(`SELECT id FROM exams ORDER BY created_at DESC LIMIT 1`)).rows[0];
  const examId = sampleExam ? sampleExam.id : '';

  const sampleStaff = (await pool.query(`SELECT id FROM profiles WHERE role = 'teacher' LIMIT 1`)).rows[0];
  const staffId = sampleStaff ? sampleStaff.id : '';

  // 1. Teacher Welfare Member Account
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${BASE_URL}/login`);
    await page.fill('input[name="username"]', 'teacher');
    await page.fill('input[name="password"]', 'password');
    await page.click('button[type="submit"]');
    await page.waitForTimeout(500);
    if (page.url().includes('setup-2fa')) {
      await page.goto(`${BASE_URL}/setup-2fa/skip`);
    }
    await page.goto(`${BASE_URL}/welfare/member`);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, '08_welfare_member.png'), fullPage: true });
    await page.close();
  }

  // 2. Teacher Diary Compose
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${BASE_URL}/login`);
    await page.fill('input[name="username"]', 'teacher');
    await page.fill('input[name="password"]', 'password');
    await page.click('button[type="submit"]');
    await page.waitForTimeout(500);
    if (page.url().includes('setup-2fa')) {
      await page.goto(`${BASE_URL}/setup-2fa/skip`);
    }
    await page.goto(`${BASE_URL}/diary/compose`);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, '09_diary_compose.png'), fullPage: true });
    await page.close();
  }

  // 3. Parent Dashboard (Multi-child view with per-child fee balance)
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${BASE_URL}/login`);
    await page.fill('input[name="username"]', 'parent');
    await page.fill('input[name="password"]', 'password');
    await page.click('button[type="submit"]');
    await page.waitForTimeout(500);
    await page.goto(`${BASE_URL}/dashboard`);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, '10_parent_dashboard.png'), fullPage: true });
    await page.close();
  }

  // 4. Printable Report Card
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 950 } });
    await page.goto(`${BASE_URL}/login`);
    await page.fill('input[name="username"]', 'headteacher');
    await page.fill('input[name="password"]', 'password');
    await page.click('button[type="submit"]');
    await page.waitForTimeout(500);
    if (page.url().includes('setup-2fa')) {
      await page.goto(`${BASE_URL}/setup-2fa/skip`);
    }
    await page.goto(`${BASE_URL}/exams/${examId}/report-card/${learnerId}`);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, '11_printable_report_card.png'), fullPage: true });
    await page.close();
  }

  // 5. Printable Payslip
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${BASE_URL}/login`);
    await page.fill('input[name="username"]', 'headteacher');
    await page.fill('input[name="password"]', 'password');
    await page.click('button[type="submit"]');
    await page.waitForTimeout(500);
    if (page.url().includes('setup-2fa')) {
      await page.goto(`${BASE_URL}/setup-2fa/skip`);
    }
    await page.goto(`${BASE_URL}/payroll/${staffId}/slip`);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, '12_printable_payslip.png'), fullPage: true });
    await page.close();
  }

  await browser.close();
  await pool.end();
  console.log('Successfully captured new screenshots to artifact directory!');
}

capture().catch(err => {
  console.error(err);
  process.exit(1);
});
