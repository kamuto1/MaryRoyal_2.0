require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
const OTPAuth = require('otpauth');
const { decryptTotpSecret } = require('../../src/lib/totp-secrets');

const pool = new Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres', allowExitOnIdle: true });

async function login(page, username, password = 'password') {
  await page.goto('/login');
  const navigationCount = await page.evaluate(() => performance.getEntriesByType('navigation').length);
  // Playwright's local test server may omit Origin and Referrer on local form
  // posts; provide the exact current origin so the production guard is tested.
  await page.context().setExtraHTTPHeaders({ origin: new URL(page.url()).origin });
  await page.fill('input[name="username"]', username);
  await page.fill('input[name="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForFunction(() => window.location.pathname !== '/login', { timeout: 10000 });
  if (['/verify-2fa', '/setup-2fa'].includes(new URL(page.url()).pathname)) {
    const afterPasswordNavigationCount = await page.evaluate(() => performance.getEntriesByType('navigation').length);
    if (afterPasswordNavigationCount !== navigationCount) throw new Error('Password-to-TOTP transition reloaded the login page.');
  }

  if (page.url().includes('/privacy/accept')) {
    await page.check('#privacy-acknowledged');
    await page.click('form[action="/privacy/accept"] button[type="submit"]');
    await page.waitForURL(url => !url.pathname.includes('/privacy/accept'));
  }

  if (page.url().includes('/setup-2fa')) {
    const secret = (await page.locator('#totp-manual-key').textContent())?.trim();
    if (!secret) throw new Error(`Could not read 2FA setup key for ${username}.`);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });
    await page.fill('input[name="token"]', totp.generate());
    await page.click('form[action="/setup-2fa"] button[type="submit"]');
    await page.waitForURL(url => !url.pathname.includes('/setup-2fa'));
  } else if (page.url().includes('/verify-2fa')) {
    const result = await pool.query('SELECT totp_secret FROM profiles WHERE username=$1', [username]);
    const encrypted = result.rows[0]?.totp_secret;
    if (!encrypted) throw new Error(`2FA secret missing for ${username}.`);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(decryptTotpSecret(encrypted)) });
    await page.fill('input[name="token"]', totp.generate());
    await page.click('form[action="/verify-2fa"] button[type="submit"]');
    await page.waitForURL(url => !url.pathname.includes('/verify-2fa'));
  }
}

module.exports = { login, pool };
