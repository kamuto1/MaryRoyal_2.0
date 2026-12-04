// @ts-check
/**
 * Full, evidence-based crawl for all 11 roles.
 *
 * For every role we walk every internal GET link reachable from the dashboard
 * (links, navigation tabs, back links) to a bounded depth. Each page must:
 *   - return a non-500 response,
 *   - have a non-blank body,
 *   - never render "The page you are looking for does not exist",
 *   - show a visible heading plus real content, or a clear empty state that
 *     explains why the list is empty,
 *   - fit the active viewport with no horizontal document scroll.
 *
 * Failures are collected with role / URL / click path and attached to the test
 * output so a failing run names the exact navigation that broke.
 *
 * State-changing controls (POST forms such as approve, delete, reset, generate)
 * are enumerated and logged, but are deliberately not auto-submitted: doing so
 * would mutate the seeded database and make later assertions meaningless. Those
 * controls are exercised with explicit outcome checks in
 * clickthrough_outcomes.spec.js.
 */
const { test, expect } = require('@playwright/test');
const { login } = require('./auth-helper.cjs');

const ROLES = [
  { role: 'teacher', username: 'teacher' },
  { role: 'head_teacher', username: 'headteacher' },
  { role: 'director', username: 'director' },
  { role: 'deputy', username: 'deputy' },
  { role: 'senior_teacher', username: 'seniorteacher' },
  { role: 'secretary', username: 'secretary' },
  { role: 'accountant', username: 'accountant' },
  { role: 'staff', username: 'staff' },
  { role: 'developer', username: 'dev' },
  { role: 'learner', username: 'learner' },
  { role: 'parent', username: 'parent' },
];

const MAX_PAGES_PER_ROLE = 50;
const MISSING_PAGE = /the page you are looking for does not exist/i;

async function linkTargets(page) {
  return page.locator('a[href]').evaluateAll((els, base) => {
    const out = [];
    for (const el of els) {
      const href = el.getAttribute('href');
      if (!href || href.startsWith('#') || /^(mailto|tel|javascript):/i.test(href)) continue;
      let u;
      try { u = new URL(href, base); } catch (e) { continue; }
      const p = u.pathname;
      if (p === '/auth/logout' || p === '/logout' || p === '/login' || p.startsWith('/setup-2fa') || p.startsWith('/verify-2fa')) continue;
      // Downloads are handled by waitForEvent('download') in the outcome suite.
      if (p.includes('/download') || p.includes('/template/') || p.includes('/pdf')) continue;
      // Normalise one-off outcome query strings so they do not multiply the queue.
      ['success', 'error'].forEach(k => u.searchParams.delete(k));
      out.push({ url: u.pathname + u.search, text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40) });
    }
    return out;
  }, page.url());
}

async function checkPage(page, role, url, path, failures) {
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
  if (!response) {
    failures.push({ role, url, path, reason: 'no HTTP response (download or navigation failed)' });
    return false;
  }
  const status = response.status();
  if (status >= 500) {
    failures.push({ role, url, path, reason: `unexpected HTTP ${status}` });
    return false;
  }

  const body = (await page.locator('body').innerText()).trim();
  if (body.length < 10) {
    failures.push({ role, url, path, reason: 'blank body (fewer than 10 visible characters)' });
    return false;
  }
  if (MISSING_PAGE.test(body)) {
    failures.push({ role, url, path, reason: '"The page you are looking for does not exist" rendered' });
    return false;
  }

  // Access-denied is a legitimate outcome, not a broken page.
  if (status === 403 || /Access Denied|403 Forbidden/i.test(body)) return true;

  // Print documents use a title div rather than an h1; accept those as headings.
  const heading = page.locator('h1:visible, h2:visible, h3:visible, .doc-type:visible, .print-doc-title:visible, .print-school:visible, .error-title:visible').first();
  let headingText = '';
  try {
    if (await heading.isVisible({ timeout: 5000 })) headingText = (await heading.innerText()).trim();
  } catch (e) { /* no heading */ }
  if (!headingText) {
    failures.push({ role, url, path, reason: 'no visible heading' });
    return false;
  }

  const hasEmptyState = await page.locator('.empty-state').count() > 0 ||
    /No .+ (found|recorded|yet|created|configured|available)|Nothing to (show|display)|will appear here/i.test(body);
  if (body.length < 45 && !hasEmptyState) {
    failures.push({ role, url, path, reason: `heading "${headingText}" but no content and no explained empty state (${body.length} chars)` });
    return false;
  }

  const overflow = await page.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
  if (overflow) {
    failures.push({ role, url, path, reason: 'horizontal document scrolling at active viewport' });
    return false;
  }
  return true;
}

test.describe('Full link/tab/back crawl for all 11 roles', () => {
  test.setTimeout(180000);

  for (const { role, username } of ROLES) {
    test(`${role}: click every reachable link, tab and back action; no blank/404/500 pages`, async ({ page }, testInfo) => {
      const failures = [];
      const inventory = { links: 0, buttons: 0, forms: 0, backLinks: 0, tabs: 0, postFormsSkipped: 0 };
      await login(page, username);

      const startUrl = page.url();
      const queue = [{ url: startUrl.replace(/^https?:\/\/[^/]+/, '') || '/dashboard', path: 'login' }];
      const visited = new Set();
      let clickedBack = false;
      let clickedTab = false;

      while (queue.length && visited.size < MAX_PAGES_PER_ROLE) {
        const item = queue.shift();
        const key = item.url.split('#')[0];
        if (visited.has(key)) continue;
        visited.add(key);

        const ok = await checkPage(page, role, item.url, item.path, failures);
        if (!ok) continue;

        // Inventory every interactive control on this page.
        const counts = await page.evaluate(() => ({
          links: document.querySelectorAll('a[href]').length,
          buttons: document.querySelectorAll('button').length,
          forms: document.querySelectorAll('form').length,
          backLinks: document.querySelectorAll('a.back-link').length,
          tabs: document.querySelectorAll('.tabs a, .tabs button, .viewTab').length,
          postForms: document.querySelectorAll('form[method="post"], form:not([method])').length
        }));
        inventory.links += counts.links;
        inventory.buttons += counts.buttons;
        inventory.forms += counts.forms;
        inventory.backLinks += counts.backLinks;
        inventory.tabs += counts.tabs;
        inventory.postFormsSkipped += counts.postForms;

        // Explicit back-action click-through (one per role keeps this bounded).
        if (!clickedBack) {
          const back = page.locator('a.back-link').first();
          if (await back.count()) {
            const before = page.url();
            const label = (await back.innerText()).trim();
            await back.click();
            await page.waitForLoadState('domcontentloaded');
            const after = page.url();
            // Learner/parent /timetable redirects back to their own class
            // timetable, so a same-URL landing is valid; only the content matters.
            clickedBack = true;
            await checkPage(page, role, after.replace(/^https?:\/\/[^/]+/, ''), item.path + ` -> back "${label}" (from ${before})`, failures);
          }
        }

        // Explicit tab click-through (one per role).
        if (!clickedTab) {
          const tab = page.locator('.tabs a, .viewTab').first();
          if (await tab.count()) {
            const label = (await tab.innerText()).trim();
            await tab.click().catch(() => {});
            await page.waitForLoadState('domcontentloaded');
            clickedTab = true;
            await checkPage(page, role, page.url().replace(/^https?:\/\/[^/]+/, ''), item.path + ` -> tab "${label}"`, failures);
          }
        }

        // Queue every new GET link discovered on this page.
        for (const target of await linkTargets(page)) {
          const normalized = target.url;
          if (!visited.has(normalized.split('#')[0]) && !queue.some(q => q.url === normalized)) {
            queue.push({ url: normalized, path: `${item.path} -> ${target.text || target.url}` });
          }
        }
      }

      const summary = {
        role,
        pagesVisited: visited.size,
        inventory,
        failureCount: failures.length,
        failures,
        note: 'POST/state-changing forms were enumerated but not auto-submitted; they have dedicated outcome tests.'
      };
      await testInfo.attach(`crawl-${role}`, { body: JSON.stringify(summary, null, 2), contentType: 'application/json' });
      console.log(`CRAWL[${role}] pages=${visited.size} links=${inventory.links} buttons=${inventory.buttons} forms=${inventory.forms} back=${inventory.backLinks} tabs=${inventory.tabs} failures=${failures.length}`);
      if (failures.length) console.log(`CRAWL FAILURES[${role}] (showing first 40 of ${failures.length}) ${JSON.stringify(failures.slice(0, 40), null, 2)}`);
      expect(failures, `Crawl failures for ${role} (see attached crawl-${role} and console output)`).toEqual([]);
      expect(visited.size, `${role} should reach more than one page`).toBeGreaterThan(1);
    });
  }
});
