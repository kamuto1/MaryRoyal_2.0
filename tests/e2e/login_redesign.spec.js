const { test, expect } = require('@playwright/test');

test('school-branded login renders cleanly on desktop and mobile', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => window.localStorage.setItem('mrs-theme', 'dark'));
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
  const verticalLayout = await page.evaluate(() => ({
    top: document.querySelector('.auth-login').getBoundingClientRect().top,
    bottom: document.querySelector('.auth-privacy').getBoundingClientRect().bottom,
    viewportHeight: window.innerHeight,
  }));
  expect(verticalLayout.top).toBeGreaterThan(0);
  expect(verticalLayout.bottom).toBeLessThan(verticalLayout.viewportHeight);

  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      targets: ['#username', '#password', '[data-password-toggle="password"]', '[data-login-submit]', '.auth-privacy a']
        .map((selector) => {
          const rect = document.querySelector(selector).getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        }),
      gaps: [
        document.querySelector('#password').getBoundingClientRect().top - document.querySelector('#username').getBoundingClientRect().bottom,
        document.querySelector('[data-login-submit]').getBoundingClientRect().top - document.querySelector('#password').getBoundingClientRect().bottom,
      ],
    }));
    expect(layout.overflow, `horizontal overflow at ${width}px`).toBe(0);
    for (const target of layout.targets) {
      expect(target.width, `touch target width at ${width}px`).toBeGreaterThanOrEqual(44);
      expect(target.height, `touch target height at ${width}px`).toBeGreaterThanOrEqual(44);
    }
    for (const gap of layout.gaps) expect(gap, `touch target spacing at ${width}px`).toBeGreaterThanOrEqual(8);
  }

  const loginTheme = await page.evaluate(() => {
    const color = (selector, property) => getComputedStyle(document.querySelector(selector))[property];
    return {
      theme: document.documentElement.dataset.theme,
      preference: document.documentElement.dataset.themePreference,
      savedTheme: window.localStorage.getItem('mrs-theme'),
      page: getComputedStyle(document.body).backgroundColor,
      accent: getComputedStyle(document.body).getPropertyValue('--accent-600').trim(),
      card: color('.auth-card', 'backgroundColor'),
    };
  });
  expect(loginTheme.theme).toBe('light');
  expect(loginTheme.preference).toBe('forced');
  expect(loginTheme.savedTheme).toBe('dark');
  expect(loginTheme.page).toBe('rgb(245, 247, 252)');
  expect(loginTheme.accent).toBe('#002EA8');
  expect(loginTheme.card).toBe('rgb(255, 255, 255)');

  await page.emulateMedia({ colorScheme: 'light' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.evaluate(() => window.localStorage.removeItem('mrs-theme'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'forced');
});
