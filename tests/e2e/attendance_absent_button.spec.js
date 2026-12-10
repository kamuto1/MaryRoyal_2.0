// @ts-check
const { test, expect } = require('@playwright/test');
const { login } = require('./auth-helper.cjs');
const TEST_DATE = `${new Date().getUTCFullYear() + 2}-01-15`;

/** DEC-041 outcome: the Absent button must actually save for a class teacher. */
test.describe('Attendance Absent button', () => {
  test('marks a learner absent, updates the count, and survives reload', async ({ page }) => {
    await login(page, 'teacher');
    await expect(page).toHaveURL(/dashboard/);

    await page.goto('/attendance');
    const link = page.locator('a[href^="/attendance/"]').first();
    await expect(link).toBeVisible();
    const href = await link.getAttribute('href');
    expect(href).toMatch(/^\/attendance\/[0-9a-f-]+$/);
    // Keep test data clear of the seeded attendance history.
    await page.goto(`${href}?date=${TEST_DATE}`);

    const firstAbsent = page.locator('.att-btn-absent').first();
    await expect(firstAbsent).toBeVisible();
    await firstAbsent.click();

    // The on-screen count and the active state must change immediately.
    await expect(page.locator('#absentCount')).toHaveText('1');
    await expect(firstAbsent).toHaveClass(/active-absent|is-active/);
    await expect(page.locator('input[id^="att_input_"]').first()).toHaveValue('absent');

    await page.locator(`form[action="${href}"] button[type="submit"]`).click();
    await expect(page).not.toHaveURL(/error/);

    await page.reload();
    await expect(page.locator('input[id^="att_input_"]').first()).toHaveValue('absent');
    await expect(page.locator('.att-btn-absent').first()).toHaveClass(/active-absent|is-active/);
  });

  test('marks the same learner Present again after Absent', async ({ page }) => {
    await login(page, 'teacher');

    await page.goto('/attendance');
    const href = await page.locator('a[href^="/attendance/"]').first().getAttribute('href');
    await page.goto(`${href}?date=${TEST_DATE}`);
    await page.locator('.att-btn-absent').first().click();
    await expect(page.locator('#absentCount')).toHaveText('1');
    await page.locator('.att-btn-present').first().click();
    await expect(page.locator('input[id^="att_input_"]').first()).toHaveValue('present');
    await expect(page.locator('#absentCount')).toHaveText('0');
    await page.locator(`form[action="${href}"] button[type="submit"]`).click();
    await page.reload();
    await expect(page.locator('input[id^="att_input_"]').first()).toHaveValue('present');
  });
});
