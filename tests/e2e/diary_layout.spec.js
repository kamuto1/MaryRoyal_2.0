// @ts-check
const { test, expect } = require('@playwright/test');
const { login } = require('./auth-helper.cjs');

const DIARY_PAGES = [
  { name: 'Teacher Diary Hub', path: '/diary', user: 'teacher' },
  { name: 'Teacher Diary Compose', path: '/diary/compose', user: 'teacher' },
  { name: 'Parent Diary Inbox', path: '/diary', user: 'parent' }
];

test.describe('Stage D: Diary Pages 375px Mobile Viewport & No Horizontal Scroll', () => {
  test.use({ viewport: { width: 375, height: 667 } });

  for (const pageInfo of DIARY_PAGES) {
    test(`No horizontal scroll at 375px on ${pageInfo.name} (${pageInfo.path})`, async ({ page }) => {
      await login(page, pageInfo.user);

      const resp = await page.goto(pageInfo.path);
      expect(resp.status()).toBe(200);

      // Verify page width <= viewport width (375px)
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      const innerWidth = await page.evaluate(() => window.innerWidth);
      expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
    });
  }
});
