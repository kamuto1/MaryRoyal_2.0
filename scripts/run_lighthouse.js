/**
 * Lighthouse mobile/Slow-4G audit for core pages on the local server.
 * Uses a real authenticated session cookie. Results are written to
 * docs/performance/lighthouse.json.
 */
const fs = require('fs');
const path = require('path');

const BASE = 'http://localhost:3000';
const PAGES = [
  { url: '/dashboard', role: 'director' },
  { url: '/exams', role: 'director' },
  { url: '/attendance', role: 'director' },
  { url: '/schemes', role: 'teacher' },
  { url: '/lesson-plans', role: 'teacher' },
  { url: '/learners', role: 'director' },
  { url: '/curriculum/items', role: 'director' },
  { url: '/welfare/member', role: 'director' },
  { url: '/diary', role: 'director' },
  { url: '/finance', role: 'director' }
];

async function cookieFor(username) {
  const login = await fetch(`${BASE}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `username=${username}&password=password`,
    redirect: 'manual'
  });
  const cookies = login.headers.getSetCookie ? login.headers.getSetCookie() : [];
  const cookie = cookies.map(c => c.split(';')[0]).join('; ');
  if (!cookie) throw new Error(`Could not obtain session cookie for ${username}`);
  return cookie;
}

(async () => {
  await cookieFor('director'); // warm the session store
  const cookiesByRole = { director: await cookieFor('director'), teacher: await cookieFor('teacher') };

  const chromeLauncher = require('chrome-launcher');
  const lighthouse = require('lighthouse').default;
  const chromePath = require('playwright').chromium.executablePath();

  const chrome = await chromeLauncher.launch({
    chromePath,
    chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
    logLevel: 'error'
  });

  const outDir = path.join('docs', 'performance');
  fs.mkdirSync(outDir, { recursive: true });
  const results = [];
  try {
    for (const target of PAGES) {
      const page = target.url;
      const cookie = cookiesByRole[target.role];
      const report = await lighthouse(`${BASE}${page}`, {
        port: chrome.port,
        output: 'json',
        logLevel: 'error',
        formFactor: 'mobile',
        screenEmulation: { mobile: true, width: 375, height: 667, deviceScaleFactor: 2.625, disabled: false },
        throttlingMethod: 'simulate',
        throttling: { rttMs: 150, throughputKbps: 1638.4, cpuSlowdownMultiplier: 4, requestLatencyMs: 562.5 },
        onlyCategories: ['performance'],
        extraHeaders: { Cookie: cookie }
      });
      const audits = report.lhr.audits;
      const bytes = Math.round(audits['total-byte-weight']?.numericValue || 0);
      const tti = Math.round(audits['interactive']?.numericValue ?? audits['interactive']?.displayValue);
      const lcp = Math.round(audits['largest-contentful-paint']?.numericValue || 0);
      results.push({
        page,
        bytes,
        ttiMs: Number.isFinite(tti) ? tti : null,
        lcpMs: Math.round(lcp),
        score: Math.round((report.lhr.categories.performance.score || 0) * 100),
        pass: bytes < 100 * 1024 && (Number.isFinite(tti) ? tti < 2000 : lcp < 2000)
      });
      console.log(`${page}: ${bytes} bytes, TTI ${tti}ms, LCP ${lcp}ms, score ${results[results.length - 1].score}`);
      fs.writeFileSync(path.join(outDir, `${page.replace(/\//g, '_') || 'root'}.report.json`), JSON.stringify(report.lhr, null, 2));
    }
  } finally {
    await chrome.kill();
  }

  const out = path.join('docs', 'performance', 'lighthouse.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({
    date: new Date().toISOString(),
    profile: 'Lighthouse mobile, Slow 4G simulation (375px, 4x CPU)',
    note: 'Measured against the authenticated local server. Node HTTP timings are not an acceptance measure.',
    results
  }, null, 2));
  const failed = results.filter(r => !r.pass);
  console.log(`\n${results.length} pages measured, ${failed.length} outside budget.`);
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
