const { test, expect } = require('@playwright/test');

test('school-branded login renders cleanly on desktop and mobile', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/login');
  await expect(page).toHaveTitle(/Sign in - Mary Royal School/);
  await expect(page.getByRole('heading', { name: 'Learning with purpose. Growing with confidence.' })).toBeVisible();
  await expect(page.getByText('Nurturing Excellence Through CBE')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await expect(page.getByLabel('Username, email or phone')).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toBeVisible();

  const desktopColumns = await page.locator('.auth-wrap').evaluate((node) => getComputedStyle(node).gridTemplateColumns);
  expect(desktopColumns.trim().split(/\s+/)).toHaveLength(2);

  await page.setViewportSize({ width: 375, height: 740 });
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  const mobileWidth = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(mobileWidth).toBe(0);
  const mobileColumns = await page.locator('.auth-wrap').evaluate((node) => getComputedStyle(node).gridTemplateColumns);
  expect(mobileColumns.trim().split(/\s+/)).toHaveLength(1);
});
