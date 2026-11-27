// @ts-check
const { test, expect } = require('@playwright/test');
const { login } = require('./auth-helper.cjs');

const WELFARE_PAGES = [
  { name: 'Member Account', path: '/welfare/member', user: 'teacher' },
  { name: 'Director Dashboard', path: '/welfare', user: 'director' },
  { name: 'Approvals Queue', path: '/welfare/approvals', user: 'director' },
  { name: 'Settings Panel', path: '/welfare/settings', user: 'director' }
];

test.describe('Stage B: Welfare Pages 375px Mobile Viewport & No Horizontal Scroll', () => {
  test.use({ viewport: { width: 375, height: 667 } });

  for (const pageInfo of WELFARE_PAGES) {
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
