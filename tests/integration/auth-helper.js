const request = require('supertest');
const OTPAuth = require('otpauth');
const { authQueryOne } = require('../../src/db/connection');
const { decryptTotpSecret } = require('../../src/lib/totp-secrets');

async function authenticateTestUser(username, password = 'password', { allowPasswordChange = false } = {}) {
  const agent = request.agent(require('../../src/server'));
  await agent.get('/login');
  const login = await agent.post('/login').type('form').send({ username, password, login_intent: 'manual' });
  if (login.status >= 400) throw new Error(`Login failed for ${username}: ${login.status}`);

  let location = login.headers.location || '';
  if (location === '/privacy/accept') {
    const notice = await agent.get(location);
    if (notice.status !== 200 || !notice.text.includes('privacy-acknowledged')) {
      throw new Error(`Privacy acknowledgement page failed for ${username}: ${notice.status}`);
    }
    const acknowledgement = await agent.post(location).type('form').send({ acknowledged: 'yes' });
    if (![302, 303].includes(acknowledgement.status)) {
      throw new Error(`Privacy acknowledgement failed for ${username}: ${acknowledgement.status}`);
    }
    location = acknowledgement.headers.location || '';
    if (location === '/privacy/accept') {
      throw new Error(`Privacy acknowledgement did not unlock the session for ${username}.`);
    }
  }
  if (location === '/setup-2fa') {
    const setup = await agent.get('/setup-2fa');
    const match = setup.text.match(/id="totp-manual-key"[^>]*>([^<]+)</);
    const secret = match?.[1]?.trim();
    if (!secret) throw new Error(`Could not read 2FA setup key for ${username}.`);
    const token = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate();
    const verified = await agent.post('/setup-2fa').type('form').send({ token });
    if (![302, 303].includes(verified.status)) throw new Error(`2FA setup failed for ${username}: ${verified.status}`);
  } else if (location === '/verify-2fa') {
    const profile = await authQueryOne('SELECT totp_secret FROM profiles WHERE username=$1', [username]);
    if (!profile?.totp_secret) throw new Error(`2FA secret missing for ${username}.`);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(decryptTotpSecret(profile.totp_secret)) });
    const verified = await agent.post('/verify-2fa').type('form').send({ token: totp.generate() });
    if (![302, 303].includes(verified.status)) throw new Error(`2FA verification failed for ${username}: ${verified.status}`);
  }

  const sessionCheck = await agent.get('/dashboard');
  if (sessionCheck.status !== 200
      && !(allowPasswordChange && sessionCheck.status === 302
        && sessionCheck.headers.location === '/accounts/change-password')) {
    throw new Error(
      `Authenticated session is not ready for ${username}: ${sessionCheck.status} ${sessionCheck.headers.location || ''}`
    );
  }

  return agent;
}

module.exports = { authenticateTestUser };
