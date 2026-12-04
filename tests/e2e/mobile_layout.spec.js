// @ts-check
const { test, expect } = require('@playwright/test');
const { login } = require('./auth-helper.cjs');

test('mobile shell keeps four role tabs, touch targets, theme, and More navigation usable', async ({ page }) => {
  await login(page, 'teacher');
  await expect(page).toHaveURL(/\/dashboard$/);
  if (page.viewportSize().width >= 900) {
    await expect(page.locator('.bottom-tabs')).toBeHidden();
    return;
  }
  await expect(page.locator('.bottom-tabs')).toBeVisible();
  await page.goto('/dashboard');

  const expectedHrefs = ['/dashboard', '/curriculum/assistant', '/attendance', '/learning/courses/manage'];
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      tabs: [...document.querySelectorAll('.bottom-tabs > a')].map(link => link.getAttribute('href')),
      targets: [...document.querySelectorAll('.bottom-tabs > a, .bottom-tabs > details > summary')]
        .map(target => {
          const rect = target.getBoundingClientRect();
          return { width: rect.width, height: rect.height, right: rect.right };
        }),
      gaps: (() => {
        const targets = [...document.querySelectorAll('.bottom-tabs > a, .bottom-tabs > details > summary')];
        return targets.slice(1).map((target, index) => target.getBoundingClientRect().left - targets[index].getBoundingClientRect().right);
      })(),
    }));

    expect(layout.overflow, `horizontal overflow at ${width}px`).toBe(0);
    expect(layout.tabs).toEqual(expectedHrefs);
    expect(layout.targets).toHaveLength(5);
    for (const target of layout.targets) {
      expect(target.width, `tab width at ${width}px`).toBeGreaterThanOrEqual(44);
      expect(target.height, `tab height at ${width}px`).toBeGreaterThanOrEqual(44);
    }
    for (const gap of layout.gaps) expect(gap, `tab spacing at ${width}px`).toBeGreaterThanOrEqual(8);
  }

  const moreMenu = page.locator('[data-more-menu]');
  const moreTrigger = moreMenu.locator('summary');
  await expect(page.getByRole('navigation', { name: 'Quick navigation' }).getByRole('link', { name: 'Courses' }))
    .toHaveAttribute('href', '/learning/courses/manage');
  await moreTrigger.click();
  await expect(moreMenu).toHaveAttribute('open', '');
  await expect(page.getByRole('navigation', { name: 'More navigation' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'More navigation' }).getByRole('link', { name: 'Courses' })).toBeVisible();
  await expect(page.locator('.nav-sheet-panel'))
    .toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const panelLayout = await page.evaluate(() => {
      const panel = document.querySelector('.nav-sheet-panel');
      const tabs = document.querySelector('.bottom-tabs');
      const panelRect = panel.getBoundingClientRect();
      const tabsRect = tabs.getBoundingClientRect();
      const riseAnimation = panel.getAnimations().find(animation => animation.animationName === 'nav-sheet-rise');
      return {
        width: panelRect.width,
        height: panelRect.height,
        viewportHeight: window.innerHeight,
        bottom: panelRect.bottom,
        tabsTop: tabsRect.top,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        animationName: getComputedStyle(panel).animationName,
        animationStart: riseAnimation?.effect.getKeyframes()[0].transform,
      };
    });
    expect(panelLayout.width, `panel width at ${width}px`).toBeLessThanOrEqual(280);
    expect(panelLayout.height, `panel height at ${width}px`).toBeGreaterThanOrEqual(panelLayout.viewportHeight * 0.8 - 1);
    expect(panelLayout.bottom, `panel bottom at ${width}px`).toBeLessThanOrEqual(panelLayout.tabsTop - 8);
    expect(panelLayout.overflow, `horizontal overflow at ${width}px`).toBe(0);
    expect(panelLayout.animationName).toBe('nav-sheet-rise');
    expect(panelLayout.animationStart).toContain('100%');
  }

  const scrollTarget = page.locator('[data-scroll-fade-target]');
  const scrollBounds = await scrollTarget.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const touchX = Math.round(scrollBounds.x + scrollBounds.width / 2);
  const touchStartY = Math.round(scrollBounds.y + scrollBounds.height * 0.75);
  const touchPoint = y => ({ x: touchX, y, id: 1, radiusX: 2, radiusY: 2, force: 1 });
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [touchPoint(touchStartY)],
  });
  for (const distance of [60, 120, 180, 240]) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [touchPoint(touchStartY - distance)],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  const scrollMetrics = await scrollTarget.evaluate(node => {
    const panel = node.closest('.nav-sheet-panel');
    return {
      scrollTop: node.scrollTop,
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
      panelScrollTop: panel.scrollTop,
    };
  });
  expect(scrollMetrics.scrollTop, JSON.stringify(scrollMetrics)).toBeGreaterThan(0);
  for (const layer of await page.locator('[data-scroll-fade-layer]').all()) {
    await expect(layer).toHaveCSS('opacity', '1');
  }

  const themeToggle = page.locator('[data-theme-toggle]');
  await expect(themeToggle).toBeVisible();
  const initialTheme = await page.locator('html').getAttribute('data-theme');
  await themeToggle.click();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', initialTheme);
  await expect(themeToggle).toHaveAttribute('aria-pressed', String(initialTheme !== 'dark'));
  if (await page.locator('html').getAttribute('data-theme') !== 'dark') await themeToggle.click();
  const darkTileIcon = await page.locator('.dash-tile:not(.dash-tile--feature) .dash-tile-icon').first().evaluate(icon => ({
    background: getComputedStyle(icon).backgroundColor,
    color: getComputedStyle(icon).color,
  }));
  expect(darkTileIcon.background).toBe('rgb(220, 231, 255)');
  expect(darkTileIcon.color).toBe('rgb(0, 46, 168)');

  await page.keyboard.press('Escape');
  await expect(moreMenu).not.toHaveAttribute('open', '');
  await expect(moreTrigger).toBeFocused();
});

test('all roles see only their four mobile destinations without overflow', async ({ page }) => {
  test.skip(page.viewportSize().width >= 900, 'Role-specific mobile navigation is hidden on desktop.');
  test.setTimeout(120000);

  const roles = [
    { username: 'teacher', hrefs: ['/dashboard', '/curriculum/assistant', '/attendance', '/learning/courses/manage'] },
    { username: 'seniorteacher', hrefs: ['/dashboard', '/curriculum/assistant', '/attendance', '/learning/courses/manage'] },
    { username: 'headteacher', hrefs: ['/dashboard', '/curriculum/dashboard', '/exams', '/staff'] },
    { username: 'deputy', hrefs: ['/dashboard', '/exams', '/attendance/dashboard', '/exams/results'] },
    { username: 'director', hrefs: ['/dashboard', '/exams/results', '/staff', '/finance'] },
    { username: 'secretary', hrefs: ['/dashboard', '/learners', '/finance', '/learners/admissions'] },
    { username: 'accountant', hrefs: ['/dashboard', '/finance', '/payroll', '/staff'] },
    { username: 'dev', hrefs: ['/dashboard', '/curriculum', '/dev', '/audit'] },
    { username: 'staff', hrefs: ['/dashboard', '/leave', '/welfare/member', '/support'] },
    { username: 'learner', hrefs: ['/dashboard', '/exams/my-results', '/timetable', '/learners/profile'] },
    { username: 'parent', hrefs: ['/dashboard', '/learning/assignments', '/finance/my-statement', '/exams/my-results'] },
  ];

  for (const role of roles) {
    await page.context().clearCookies();
    await login(page, role.username);
    await expect(page).toHaveURL(/\/dashboard$/);
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 740 });
      const layout = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        hrefs: [...document.querySelectorAll('.bottom-tabs > a')].map(link => link.getAttribute('href')),
      }));
      expect(layout.overflow, `${role.username} overflow at ${width}px`).toBe(0);
      expect(layout.hrefs, `${role.username} tabs`).toEqual(role.hrefs);
    }
  }
});

test('learning library and course management fit mobile screens', async ({ page }) => {
  test.skip(page.viewportSize().width >= 900, 'Learning mobile layout checks run on the mobile project.');
  await login(page, 'learner');
  await page.goto('/learning/courses');
  await expect(page.getByRole('heading', { name: 'My Learning' })).toBeVisible();

  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `learning library overflow at ${width}px`).toBe(0);
    const navLinkHeights = await page.locator('.learning-nav-links a')
      .evaluateAll(links => links.map(link => link.getBoundingClientRect().height));
    for (const height of navLinkHeights) {
      expect(height, `learning navigation target at ${width}px`).toBeGreaterThanOrEqual(44);
    }
    const courseAction = page.locator('.learning-course-cta').first();
    if (await courseAction.count()) {
      const height = await courseAction.evaluate(element => element.getBoundingClientRect().height);
      expect(height, `course action height at ${width}px`).toBeGreaterThanOrEqual(44);
    }
  }

  const firstCourse = page.locator('.learning-course-card h3 a').first();
  if (await firstCourse.count()) {
    await firstCourse.click();
    await expect(page.locator('.learning-course-hero')).toBeVisible();
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 740 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `course detail overflow at ${width}px`).toBe(0);
      const backLinkHeight = await page.locator('.learning-back-link').evaluate(link => link.getBoundingClientRect().height);
      expect(backLinkHeight).toBeGreaterThanOrEqual(44);
    }
  }

  await page.context().clearCookies();
  await login(page, 'teacher');
  await page.goto('/learning/courses/manage');
  await expect(page.getByRole('heading', { name: 'Courses', exact: true })).toBeVisible();
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `course management overflow at ${width}px`).toBe(0);
    const primaryActionHeight = await page.getByRole('link', { name: 'Create course' })
      .evaluate(link => link.getBoundingClientRect().height);
    expect(primaryActionHeight).toBeGreaterThanOrEqual(44);
  }

  await page.getByRole('link', { name: 'Create course' }).click();
  await expect(page.getByRole('heading', { name: 'Create a free course' })).toBeVisible();
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const formLayout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      gridColumns: getComputedStyle(document.querySelector('.learning-authoring-panel .grid-2')).gridTemplateColumns.split(' ').length,
      controlHeights: [...document.querySelectorAll('.learning-authoring-form .form-control')]
        .filter(control => control.getClientRects().length > 0)
        .map(control => control.getBoundingClientRect().height),
      submitHeight: document.querySelector('.learning-submit-course').getBoundingClientRect().height,
    }));
    expect(formLayout.overflow, `course form overflow at ${width}px`).toBe(0);
    expect(formLayout.gridColumns, `course form columns at ${width}px`).toBe(1);
    for (const height of formLayout.controlHeights) {
      expect(height, `course form control at ${width}px`).toBeGreaterThanOrEqual(44);
    }
    expect(formLayout.submitHeight).toBeGreaterThanOrEqual(44);
  }
});

test('simple data tables become labelled cards on narrow screens', async ({ page }) => {
  await page.goto('/login');
  await page.setContent(`
    <div class="table-responsive">
      <table>
        <thead><tr><th>Learner</th><th>Admission number</th></tr></thead>
        <tbody><tr><td><a href="/learners/1">Amina</a></td><td>MR-001</td></tr></tbody>
      </table>
    </div>
  `);
  const assetUrl = new URL('/static/', page.url()).href;
  await page.addStyleTag({ url: new URL('css/style.min.css', assetUrl).href });
  await page.addScriptTag({ url: new URL('js/app.min.js', assetUrl).href });
  await page.setViewportSize({ width: 360, height: 740 });

  const table = page.locator('table');
  await expect(table).toHaveClass(/stack-cards/);
  await expect(table.locator('tbody td').nth(0)).toHaveAttribute('data-label', 'Learner');
  await expect(table.locator('tbody td').nth(1)).toHaveAttribute('data-label', 'Admission number');
  const layout = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    display: getComputedStyle(document.querySelector('table')).display,
    label: getComputedStyle(document.querySelector('td'), '::before').content,
  }));
  expect(layout.overflow).toBe(0);
  expect(layout.display).toBe('block');
  expect(layout.label).toContain('Learner');
});
