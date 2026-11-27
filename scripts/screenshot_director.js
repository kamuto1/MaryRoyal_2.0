const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('http://localhost:3000/login');
  await page.fill('input[name="username"]', 'director');
  await page.fill('input[name="password"]', 'password');
  await page.click('button[type="submit"]');
  await page.waitForTimeout(500);
  if (page.url().includes('setup-2fa')) {
    await page.goto('http://localhost:3000/setup-2fa/skip');
  }
  await page.goto('http://localhost:3000/dashboard');
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'C:/Users/spectre/.gemini/antigravity/brain/3fa24fd6-4046-410b-adfb-613ff7d49422/director_fixed.png', fullPage: true });
  await browser.close();
  console.log('Captured director_fixed.png successfully!');
})();
