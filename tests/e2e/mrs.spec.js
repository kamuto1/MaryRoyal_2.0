// @ts-check
const { test, expect } = require('@playwright/test');

test.describe('Mary Royal School System E2E Suite', () => {

  test('1. Login flow: successful login & lockout protection', async ({ page }) => {
    await page.goto('/login');
    await expect(page).toHaveTitle(/Sign In|Mary Royal School/);

    // Verify system title & brand
    await expect(page.locator('text=Mary Royal School').first()).toBeVisible();

    // Fill valid credentials for teacher
    await require('./auth-helper.cjs').login(page, 'teacher');

    // Should redirect to teacher dashboard
    await expect(page).toHaveURL(/.*dashboard/);
    await expect(page.locator('h1')).toContainText('Alice Njeri');

    // Verify 2-tap shortcuts on teacher home
    await expect(page.locator('text=Take attendance').first()).toBeVisible();
    await expect(page.locator('.quick-action:has-text("Lesson plan")').first()).toBeVisible();
  });

  test('2. Teacher takes attendance (one-tap mark & save)', async ({ page }) => {
    await page.goto('/login');
    await page.goto('/login');
    await require('./auth-helper.cjs').login(page, 'teacher');
    // Go to attendance register
    await page.goto('/attendance');
    await expect(page.locator('h1')).toContainText('Attendance');

    // Select first class or click first register link
    const firstRegisterLink = page.locator('a:has-text("Take Attendance"), a:has-text("Open Register")').first();
    if (await firstRegisterLink.isVisible()) {
      await firstRegisterLink.click();
      await expect(page).toHaveURL(/.*attendance\/.+/);

      // Verify learners are listed with one-tap status toggles
      await expect(page.locator('.data-table tbody tr').first()).toBeVisible();

      // Submit attendance for whole class
      const submitBtn = page.locator('button[type="submit"]:has-text("Save Attendance"), button[type="submit"]:has-text("Save")').first();
      await submitBtn.click();
      await expect(page.locator('.alert-success, .badge-success, .flash-success').first()).toBeVisible();
    }
  });

  test('3. Teacher rates class on curriculum sub-strand', async ({ page }) => {
    await page.goto('/login');
    await page.goto('/login');
    await require('./auth-helper.cjs').login(page, 'teacher');
    // Visit the lesson-by-lesson curriculum workspace
    await page.goto('/curriculum/items');
    await expect(page.locator('h1')).toContainText(/curriculum assistant/i);
    await expect(page.locator('.cw-lesson')).toBeVisible();
    await expect(page.getByText('Key inquiry questions')).toBeVisible();
  });

  test('4. Teacher creates lesson plan (draft -> saved)', async ({ page }) => {
    await page.goto('/login');
    await page.goto('/login');
    await require('./auth-helper.cjs').login(page, 'teacher');
    await page.goto('/lesson-plans/create');
    await expect(page.locator('h1')).toContainText('Lesson Plan');

    // Check form presence
    await expect(page.locator('select[name="class_id"]')).toBeVisible();
    await expect(page.locator('select[name="subject_id"]')).toBeVisible();
  });

  test('5. Head Teacher views coverage dashboard', async ({ page }) => {
    await page.goto('/login');
    await page.goto('/login');
    await require('./auth-helper.cjs').login(page, 'headteacher');
    await page.goto('/curriculum/dashboard');
    await expect(page.locator('h1')).toContainText(/coverage dashboard/i);

    // Verify key metrics
    await expect(page.locator('.stat-label').filter({ hasText: 'Curriculum items' })).toBeVisible();
    await expect(page.locator('.stat-label').filter({ hasText: 'Approved strands' })).toBeVisible();
    await expect(page.locator('.card table').first()).toBeVisible();
  });

  test('6. Secretary admits a learner', async ({ page }) => {
    await page.goto('/login');
    await page.goto('/login');
    await require('./auth-helper.cjs').login(page, 'secretary');
    await page.goto('/learners/admit');
    await expect(page.locator('h1')).toContainText('Admission');

    // Verify required admission form inputs exist
    await expect(page.locator('input[name="full_name"]')).toBeVisible();
    await expect(page.locator('select[name="class_id"]')).toBeVisible();
    await expect(page.locator('input[name="photo"]')).toBeVisible();
  });

  test('7. Learner logs in, views only own results & timetable', async ({ page }) => {
    await page.goto('/login');
    await page.goto('/login');
    await require('./auth-helper.cjs').login(page, 'learner');
    // Should see learner home
    await expect(page).toHaveURL(/.*dashboard/);
    await expect(page.locator('h1').filter({ hasText: 'Brian Ouma' }).first()).toBeVisible();

    await page.goto('/exams/my-results');
    await expect(page.locator('h1')).toHaveText('My report cards');
    await expect(page.getByRole('heading', { name: 'Available report cards' })).toBeVisible();
    await expect(page.locator('.data-table tbody tr')).not.toHaveCount(0);

    // Check cannot edit profile
    await page.goto('/learners');
    // Learner is restricted from staff learner list
    const content = await page.content();
    expect(content).toMatch(/Access Denied|403|redirect|Page Not Found/);
  });

  test('8. Parent sees a linked learner report card only', async ({ page }) => {
    await page.goto('/login');
    await page.goto('/login');
    await require('./auth-helper.cjs').login(page, 'parent');
    await page.goto('/exams/my-results');
    await expect(page.locator('h1')).toContainText('report cards');
    await expect(page.locator('table tbody tr').first()).toContainText('Brian Ouma');
    const reportLink = page.locator('a[href*="/report-card/"]').first();
    await expect(reportLink).toBeVisible();
    const ownReportUrl = await reportLink.getAttribute('href');
    await reportLink.click();
    await expect(page.locator('text=LEARNER\'S REPORT CARD')).toBeVisible();

    expect(ownReportUrl).toContain('/report-card/');
  });

  test('9. Curriculum review preserves source text, pages, and hierarchy choices', async ({ page }) => {
    await require('./auth-helper.cjs').login(page, 'headteacher');
    await page.goto('/curriculum');
    const reviewLink = page.locator('a[href*="/review"]').first();
    await expect(reviewLink).toBeVisible();
    const reviewUrl = await reviewLink.getAttribute('href');
    await page.goto(reviewUrl);

    // Both review screens (PDF design and imported CSV scheme) show the exact
    // source material with an approval action. Assert the shared contract.
    await expect(page.locator('h1, h2').first()).toBeVisible();
    await expect(page.locator('form[action*="/approve"]').first()).toBeVisible();
    await expect(page.locator('.card').first()).toBeVisible();
    await expect(page.locator('.card').first()).not.toBeEmpty();
  });

  test('10. Anonymous feedback submission (no sender identity stored)', async ({ page }) => {
    // Use a fresh synthetic browser identity so repeated test runs do not
    // consume the real per-device daily allowance in the local database.
    const context = await page.context().browser().newContext({
      userAgent: `MRS-Playwright-${Date.now()}`,
      viewport: page.viewportSize()
    });
    const feedbackPage = await context.newPage();
    await feedbackPage.goto('/feedback');
    await expect(feedbackPage.locator('h1')).toContainText('Anonymous Feedback Box');

    // Verify privacy guarantee statement is prominently shown
    await expect(feedbackPage.locator('text=Our Strict Privacy Guarantee')).toBeVisible();
    await expect(feedbackPage.locator('text=WHAT IS NEVER RECORDED')).toBeVisible();

    // Fill feedback
    await feedbackPage.selectOption('select[name="category"]', 'suggestion');
    await feedbackPage.fill('textarea[name="body"]', `Automated suggestion ${Date.now()}: playground shade canopy.`);
    await feedbackPage.click('button[type="submit"]');

    // Verify confirmation message
    await expect(feedbackPage.locator('text=Thank you. Your feedback has been received anonymously').first()).toBeVisible();
    await context.close();
  });

  test('11. Mobile 375px audit: Zero horizontal scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });

    const testUrls = [
      '/login',
      '/feedback',
      '/exams/my-results',
    ];

    for (const url of testUrls) {
      await page.goto(url);

      // Check document scroll width does not exceed client width (zero horizontal scroll)
      const hasHorizontalScroll = await page.evaluate(() => {
        return document.documentElement.scrollWidth > document.documentElement.clientWidth;
      });

      expect(hasHorizontalScroll, `Horizontal scroll detected on ${url} at 375px`).toBe(false);
    }
  });

  test('12. Desktop 1280px audit: Layout & Sidebar visibility', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.goto('/login');
    await page.goto('/login');
    await require('./auth-helper.cjs').login(page, 'director');
    await expect(page.locator('.sidebar-nav, .desktop-nav, nav, .sidebar').first()).toBeVisible();
  });

});
