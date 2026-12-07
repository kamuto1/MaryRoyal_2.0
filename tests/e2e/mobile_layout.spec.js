// @ts-check
const { test, expect } = require('@playwright/test');
const { login } = require('./auth-helper.cjs');

test('mobile shell keeps role tabs, light mode, sign-out, and the More drawer usable', async ({ page }) => {
  await login(page, 'teacher');
  await expect(page).toHaveURL(/\/dashboard$/);
  if (page.viewportSize().width >= 900) {
    await expect(page.locator('.bottom-tabs')).toBeHidden();
    await expect(page.locator('.topbar-logout-form')).toBeVisible();
    return;
  }
  await expect(page.locator('.bottom-tabs')).toBeVisible();
  await expect(page.locator('.mobile-back')).toHaveCount(0);
  await expect(page.locator('.topbar')).toHaveCSS('background-color', 'rgb(0, 46, 168)');
  await expect(page.locator('.bottom-tabs')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await page.goto('/dashboard');
  await page.evaluate(() => window.localStorage.setItem('mrs-theme', 'dark'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('[data-theme-toggle]')).toHaveCount(0);

  const expectedHrefs = ['/dashboard', '/attendance', '/learning'];
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      navOverflow: document.querySelector('.bottom-tabs').scrollWidth - document.querySelector('.bottom-tabs').clientWidth,
      navHeight: document.querySelector('.bottom-tabs').getBoundingClientRect().height,
      iconSize: document.querySelector('.bottom-tabs .b-icon').getBoundingClientRect().width,
      labelFontSize: Number.parseFloat(getComputedStyle(
        document.querySelector('.bottom-tabs a > span:not(.tab-badge)')
      ).fontSize),
      tabs: [...document.querySelectorAll('.bottom-tabs > a')].map(link => link.getAttribute('href')),
      labelsFit: [...document.querySelectorAll(
        '.bottom-tabs > a > span:not(.tab-badge), .bottom-tabs > details > summary > span:not(.more-tab-icon):not(.more-tab-dot)'
      )].map(label => label.scrollWidth <= label.clientWidth),
      teacherTileColumns: getComputedStyle(document.querySelector('.dash--teacher .dash-tiles'))
        .gridTemplateColumns.split(' ').length,
      teacherTileCount: document.querySelectorAll('.dash--teacher .dash-tiles > .dash-tile').length,
      teacherFeatureColumnEnd: getComputedStyle(
        document.querySelector('.dash--teacher .dash-tile--feature')
      ).gridColumnEnd,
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
    expect(layout.navOverflow, `navigation overflow at ${width}px`).toBe(0);
    expect(layout.navHeight, `navigation height at ${width}px`).toBeGreaterThanOrEqual(60);
    expect(layout.navHeight, `navigation height at ${width}px`).toBeLessThanOrEqual(80);
    expect(layout.iconSize, `navigation icon size at ${width}px`).toBeGreaterThanOrEqual(22);
    expect(layout.labelFontSize, `navigation label size at ${width}px`).toBeGreaterThanOrEqual(11);
    expect(layout.tabs).toEqual(expectedHrefs);
    expect(layout.labelsFit, `all navigation labels fit at ${width}px`).toEqual([true, true, true, true]);
    expect(layout.teacherTileColumns, `teacher shortcuts use two columns at ${width}px`).toBe(2);
    expect(layout.teacherTileCount).toBe(5);
    expect(layout.teacherFeatureColumnEnd).toBe('-1');
    expect(layout.targets).toHaveLength(4);
    for (const target of layout.targets) {
      expect(target.width, `tab width at ${width}px`).toBeGreaterThanOrEqual(44);
      expect(target.height, `tab height at ${width}px`).toBeGreaterThanOrEqual(44);
    }
    for (const gap of layout.gaps) expect(gap, `tab spacing at ${width}px`).toBeGreaterThanOrEqual(8);
  }

  const moreMenu = page.locator('[data-more-menu]');
  const moreTrigger = moreMenu.locator('summary');
  await expect(page.getByRole('navigation', { name: 'Quick navigation' }).getByRole('link', { name: 'E-learning' }))
    .toHaveAttribute('href', '/learning');
  await moreTrigger.click();
  await expect(moreMenu).toHaveAttribute('open', '');
  await expect(page.getByRole('navigation', { name: 'More navigation' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'More navigation' }).getByRole('link', { name: 'E-learning' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'More navigation' }).getByRole('link', { name: 'Curriculum assistant' })).toBeVisible();
  await expect(page.locator('.nav-sheet-panel .sidebar-heading').first()).toHaveCSS('text-align', 'center');
  await expect(page.locator('.nav-sheet-panel')).toHaveCSS('background-color', 'rgb(238, 243, 255)');
  await expect(page.locator('.nav-sheet-close span')).toBeHidden();
  const closeSize = await page.locator('.nav-sheet-close').evaluate(button => {
    const rect = button.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  });
  expect(closeSize.width, 'close control stays compact').toBeLessThanOrEqual(48);
  expect(closeSize.height, 'close control remains easy to tap').toBeGreaterThanOrEqual(40);
  const logoutSize = await page.locator('.nav-sheet-logout-form').evaluate(form => {
    const rect = form.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  });
  expect(logoutSize.width, 'sign-out action stays compact').toBeLessThanOrEqual(164);
  expect(logoutSize.height, 'sign-out form stays compact').toBeLessThanOrEqual(62);
  await expect(page.locator('.nav-sheet-logout')).toHaveCSS('background-color', 'rgb(0, 26, 94)');
  await expect(page.locator('.nav-sheet-logout')).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(page.locator('.nav-sheet-panel'))
    .toHaveCSS('transform', 'none');
  await expect(page.locator('.topbar-logout-form')).toBeHidden();
  await expect(page.locator('.nav-sheet-logout-form')).toBeVisible();
  await expect(page.locator('form[data-confirm-signout]:visible')).toHaveCount(1);
  await expect(page.locator('.nav-sheet-logout')).toHaveAccessibleName('Sign out');
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const panelLayout = await page.evaluate(() => {
      const panel = document.querySelector('.nav-sheet-panel');
      const panelRect = panel.getBoundingClientRect();
      return {
        width: panelRect.width,
        height: panelRect.height,
        top: panelRect.top,
        headerHeight: document.querySelector('.topbar').getBoundingClientRect().height,
        right: panelRect.right,
        viewportHeight: window.innerHeight,
        viewportWidth: window.innerWidth,
        bottom: panelRect.bottom,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(panelLayout.width, `panel width at ${width}px`).toBeLessThanOrEqual(260);
    expect(panelLayout.height, `panel fills the screen below the header at ${width}px`)
      .toBeCloseTo(panelLayout.viewportHeight - panelLayout.headerHeight, 0);
    expect(panelLayout.top, `panel starts below the header at ${width}px`)
      .toBeCloseTo(panelLayout.headerHeight, 0);
    expect(panelLayout.bottom, `panel reaches the bottom of the screen at ${width}px`)
      .toBeCloseTo(panelLayout.viewportHeight, 0);
    expect(panelLayout.right, `panel right edge at ${width}px`).toBeLessThanOrEqual(panelLayout.viewportWidth + 1);
    expect(panelLayout.overflow, `horizontal overflow at ${width}px`).toBe(0);
  }

  const scrollTarget = page.locator('[data-scroll-fade-target]');
  const scrollBounds = await scrollTarget.boundingBox();
  const touchX = Math.round(scrollBounds.x + scrollBounds.width / 2);
  const touchPoint = y => ({ x: touchX, y, id: 1, radiusX: 2, radiusY: 2, force: 1 });
  const swipe = async (startY, direction) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [touchPoint(startY)],
    });
    for (const distance of [60, 120, 180, 240]) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [touchPoint(startY + direction * distance)],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  };
  await swipe(Math.round(scrollBounds.y + scrollBounds.height * 0.75), -1);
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

  await swipe(Math.round(scrollBounds.y + scrollBounds.height * 0.25), 1);
  const reverseScrollTop = await scrollTarget.evaluate(node => node.scrollTop);
  expect(reverseScrollTop, 'a downward swipe should scroll back toward the start of the menu')
    .toBeLessThan(scrollMetrics.scrollTop);

  await scrollTarget.evaluate(node => { node.scrollTop = 0; });
  const documentTimeOrigin = await page.evaluate(() => performance.timeOrigin);
  await swipe(Math.round(scrollBounds.y + 30), 1);
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentTimeOrigin);

  await page.keyboard.press('Escape');
  await expect(moreMenu).not.toHaveAttribute('open', '');
  await expect(moreTrigger).toBeFocused();

  const logoutDialog = page.getByRole('alertdialog', { name: 'Are you sure?' });
  await moreTrigger.click();
  await page.locator('.nav-sheet-logout').click();
  await expect(logoutDialog).toBeVisible();
  await expect(logoutDialog).toContainText('You will be signed out of your account.');
  await logoutDialog.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
});

test('all roles see two-column dashboard shortcuts and primary mobile destinations without overflow', async ({ page }) => {
  test.skip(page.viewportSize().width >= 900, 'Role-specific mobile navigation is hidden on desktop.');
  test.setTimeout(120000);

  const roles = [
    { username: 'teacher', hrefs: ['/dashboard', '/attendance', '/learning'] },
    { username: 'seniorteacher', hrefs: ['/dashboard', '/attendance', '/learning'] },
    { username: 'headteacher', hrefs: ['/dashboard', '/curriculum/dashboard', '/exams'] },
    { username: 'deputy', hrefs: ['/dashboard', '/exams', '/attendance/dashboard'] },
    { username: 'director', hrefs: ['/dashboard', '/exams/results', '/finance'] },
    { username: 'secretary', hrefs: ['/dashboard', '/learners', '/finance'] },
    { username: 'accountant', hrefs: ['/dashboard', '/finance', '/payroll'] },
    { username: 'dev', hrefs: ['/dashboard', '/curriculum', '/dev'] },
    { username: 'staff', hrefs: ['/dashboard', '/leave', '/welfare/member'] },
    { username: 'learner', hrefs: ['/dashboard', '/exams/my-results', '/learning'] },
    { username: 'parent', hrefs: ['/dashboard', '/learning', '/finance/my-statement'] },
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
        shortcutColumns: (() => {
          const grid = document.querySelector('.dash-tiles');
          return grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : null;
        })(),
      }));
      expect(layout.overflow, `${role.username} overflow at ${width}px`).toBe(0);
      expect(layout.hrefs, `${role.username} tabs`).toEqual(role.hrefs);
      if (layout.shortcutColumns !== null) {
        expect(layout.shortcutColumns, `${role.username} shortcuts at ${width}px`).toBe(2);
      }
    }
  }
});

test('learner shortcuts and learning pages fit mobile screens', async ({ page }) => {
  test.skip(page.viewportSize().width >= 900, 'Learner mobile layout checks run on the mobile project.');
  await login(page, 'learner');
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('heading', { name: 'Quick actions' })).toBeVisible();

  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const tileLayout = await page.locator('.dash--learner .dash-tiles').evaluate(grid => {
      const feature = grid.querySelector('.dash-tile--feature');
      return {
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        count: grid.querySelectorAll(':scope > .dash-tile').length,
        featureColumnEnd: getComputedStyle(feature).gridColumnEnd,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(tileLayout.columns, `learner shortcuts use two columns at ${width}px`).toBe(2);
    expect(tileLayout.count).toBe(7);
    expect(tileLayout.featureColumnEnd).toBe('-1');
    expect(tileLayout.overflow, `learner dashboard overflow at ${width}px`).toBe(0);
  }

  await page.goto('/learning');
  await expect(page.getByRole('heading', { name: 'E-learning' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Explore courses' })).toHaveAttribute('href', '/learning/courses');
  await expect(page.getByRole('link', { name: 'View assignments' })).toHaveAttribute('href', '/learning/assignments');
  await expect(page.getByRole('link', { name: 'Join a lesson' })).toHaveAttribute('href', '/learning/live');
  await page.goto('/learning/courses');
  await expect(page.getByRole('heading', { name: 'My Learning' })).toBeVisible();
  await expect(page.locator('.learning-nav-label')).toHaveCount(0);

  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      topbarColor: getComputedStyle(document.querySelector('.topbar')).backgroundColor,
      learningNavColor: getComputedStyle(document.querySelector('.learning-nav')).backgroundColor,
      navLinksOverflow: document.querySelector('.learning-nav-links').scrollWidth
        - document.querySelector('.learning-nav-links').clientWidth,
      navLinkHeights: [...document.querySelectorAll('.learning-nav-links a')]
        .map(link => link.getBoundingClientRect().height),
    }));
    expect(layout.overflow, `learning library overflow at ${width}px`).toBe(0);
    expect(layout.topbarColor, `Header remains royal blue at ${width}px`)
      .toBe('rgb(0, 46, 168)');
    expect(layout.learningNavColor, `E-learning navigation remains deep blue at ${width}px`)
      .toBe('rgb(0, 26, 94)');
    expect(layout.navLinksOverflow, `learning navigation should wrap without scrolling at ${width}px`)
      .toBe(0);
    for (const height of layout.navLinkHeights) {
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
