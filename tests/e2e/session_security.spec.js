const { test, expect } = require('@playwright/test');

test('browser Back requires sign-in again after logout', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Username, email or phone').fill('teacher');
  await page.getByLabel('Password', { exact: true }).fill('password');
  await page.getByRole('button', { name: 'Sign in securely' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.locator('#idleLogoutForm').evaluate(form => form.submit());
  await expect(page).toHaveURL(/\/login(?:\?.*)?$/);

  await page.goBack({ waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(/\/login(?:\?.*)?$/);
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
});
