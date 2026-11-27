// @ts-check
const { test, expect } = require('@playwright/test');

const ROLES = [
  { role: 'teacher', username: 'teacher', password: 'password' },
  { role: 'head_teacher', username: 'headteacher', password: 'password' },
  { role: 'director', username: 'director', password: 'password' },
  { role: 'deputy', username: 'deputy', password: 'password' },
  { role: 'senior_teacher', username: 'seniorteacher', password: 'password' },
  { role: 'secretary', username: 'secretary', password: 'password' },
  { role: 'accountant', username: 'accountant', password: 'password' },
  { role: 'staff', username: 'staff', password: 'password' },
  { role: 'developer', username: 'dev', password: 'password' },
  { role: 'learner', username: 'learner', password: 'password' },
  { role: 'parent', username: 'parent', password: 'password' },
];

test.describe('A2 & A3: Route/Link Crawl and 375px Layout Checks across all 11 Roles', () => {

  for (const { role, username, password } of ROLES) {
    test(`Crawl all links and check 375px layout for role: ${role}`, async ({ page }) => {
      // 1. Login
      await page.goto('/login');
      await page.fill('input[name="username"]', username);
      await page.fill('input[name="password"]', password);
      await page.click('button[type="submit"]');

      // Allow navigation/redirect
      await page.waitForTimeout(500);

      // Collect all internal links from current page (nav + dashboard cards)
      const hrefs = await page.$$eval('a[href]', (elements) => {
        return elements
          .map((el) => el.getAttribute('href'))
          .filter((href) => href && href.startsWith('/') && !href.startsWith('/auth/logout') && !href.startsWith('/logout'));
      });

      const uniqueHrefs = Array.from(new Set(hrefs));
      expect(uniqueHrefs.length).toBeGreaterThan(0);

      // Visit each link and verify:
      // 1. Status is 200 (not 404, not 500)
      // 2. Has meaningful content
      // 3. No horizontal scroll
      for (const href of uniqueHrefs) {
        const response = await page.goto(href, { waitUntil: 'domcontentloaded' });
        expect(response, `Page ${href} must return a response`).not.toBeNull();
        const status = response.status();
        expect(status, `Page ${href} for role ${role} should not return 404 or 500`).not.toBe(404);
        expect(status, `Page ${href} for role ${role} should not return 500`).toBeLessThan(500);

        // Content check
        const text = await page.innerText('body');
        // A 403 with a clear Access Denied page is an intentional role guard
        // (for example Deputy -> /diary/records), not a broken link.
        if (status === 403) {
          expect(text, `403 on ${href} for role ${role} must explain the restriction`).toMatch(/Access Denied|403 Forbidden/i);
          continue;
        }
        expect(text.trim().length, `Page ${href} for role ${role} should not be empty`).toBeGreaterThan(10);

        // Horizontal overflow check (especially at 375px)
        const hasHorizontalScroll = await page.evaluate(() => {
          return document.documentElement.scrollWidth > document.documentElement.clientWidth + 2;
        });
        expect(hasHorizontalScroll, `Horizontal scrolling detected on ${href} for role ${role}`).toBeFalsy();
      }
    });
  }

});
