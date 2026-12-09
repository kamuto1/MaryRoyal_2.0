const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const OTPAuth = require('otpauth');
const QRCode = require('qrcode');
const { metric } = require('@vercel/functions');
const { query, queryOne, authQuery, authQueryOne } = require('../db/connection');
const { requireAuth } = require('../middleware/auth');
const { PRIVACY_NOTICE_VERSION } = require('../lib/privacy-notice');
const TWO_FA_ROLES = ['developer', 'director', 'head_teacher', 'accountant'];
const { encryptTotpSecret, decryptTotpSecret, isEncryptedTotpSecret } = require('../lib/totp-secrets');

function safeLoginRedirect(value) {
  return typeof value === 'string' && value.startsWith('/')
    && !value.startsWith('//') && !value.includes('\\')
    ? value
    : '/dashboard';
}

function getPostAuthDestination(req) {
  const user = req.session.user;
  if (user.privacy_notice_version !== PRIVACY_NOTICE_VERSION) return '/privacy/accept';
  if (user.must_change_password) {
    delete req.session.afterLoginRedirect;
    return '/accounts/change-password';
  }
  if (TWO_FA_ROLES.includes(user.role) && !user.totp_verified) {
    return user.totp_enabled ? '/verify-2fa' : '/setup-2fa';
  }
  const destination = req.session.afterLoginRedirect || '/dashboard';
  delete req.session.afterLoginRedirect;
  return destination;
}

// ---------------------------------------------------------------------------
// Rate limiter – 5 login attempts per 15 min per IP
// ---------------------------------------------------------------------------
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 1000 : 50, // allows test runs; account lockout handles 5 failed attempts
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true, // Only failed requests count against rate limit
  keyGenerator: (req) => req.body?.username || req.ip,
  handler: (_req, res) => {
    return res.render('auth/login.njk', {
      error: 'Too many login attempts. Please wait 15 minutes and try again.'
    });
  }
});

const twoFactorLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 1000 : 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).render('auth/verify-2fa.njk', {
    error: 'Too many verification attempts. Please wait 15 minutes and try again.'
  })
});

const twoFactorResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 1000 : 3,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.session?.user?.id || req.ip,
  handler: (_req, res) => res.status(429).render('auth/verify-2fa.njk', {
    error: 'Too many reset attempts. Please wait 15 minutes and try again.'
  })
});

// ---------------------------------------------------------------------------
// GET /login
// ---------------------------------------------------------------------------
router.get('/privacy', (req, res) => {
  res.render('auth/privacy.njk', { privacyNoticeVersion: PRIVACY_NOTICE_VERSION });
});

router.get('/privacy/accept', requireAuth, (req, res) => {
  if (req.session.user.privacy_notice_version === PRIVACY_NOTICE_VERSION) {
    return res.redirect(getPostAuthDestination(req));
  }
  res.set('Cache-Control', 'no-store');
  res.render('auth/privacy.njk', {
    acknowledgementRequired: true,
    privacyNoticeVersion: PRIVACY_NOTICE_VERSION,
    error: null
  });
});

router.post('/privacy/accept', requireAuth, async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  try {
    if (req.body.acknowledged !== 'yes') {
      outcome = 'not_acknowledged';
      res.status(400).set('Cache-Control', 'no-store').render('auth/privacy.njk', {
        acknowledgementRequired: true,
        privacyNoticeVersion: PRIVACY_NOTICE_VERSION,
        error: 'Please confirm that you have read the privacy notice before continuing.'
      });
      return;
    }

    await authQuery(
      `INSERT INTO privacy_notice_acknowledgements (profile_id, notice_version)
       VALUES ($1, $2)
       ON CONFLICT (profile_id, notice_version) DO NOTHING`,
      [req.session.user.id, PRIVACY_NOTICE_VERSION]
    );
    await authQuery(
      `INSERT INTO audit_log (actor_id, action, table_name, after_data)
       VALUES ($1, 'ACKNOWLEDGE_PRIVACY_NOTICE', 'privacy_notice_acknowledgements', $2)`,
      [req.session.user.id, JSON.stringify({ notice_version: PRIVACY_NOTICE_VERSION })]
    );

    req.session.user.privacy_notice_version = PRIVACY_NOTICE_VERSION;
    outcome = 'success';
    return res.redirect(getPostAuthDestination(req));
  } catch (error) {
    return next(error);
  } finally {
    metric('auth.privacy_notice.acknowledgements', 1, { outcome });
    metric('auth.privacy_notice.acknowledgement_duration_ms', performance.now() - startedAt, { outcome });
  }
});

router.get('/login', (req, res) => {
  if (req.session?.user) return res.redirect(getPostAuthDestination(req));
  res.render('auth/login.njk', {
    redirect: req.query.redirect || '',
    error: req.query.expired ? 'You were signed out after 15 minutes of inactivity. Please sign in again.' : ''
  });
});

// ---------------------------------------------------------------------------
// POST /login
// ---------------------------------------------------------------------------
router.post('/login', loginLimiter, async (req, res) => {
  const { username, password, redirect, login_intent } = req.body;

  if (login_intent !== 'manual') {
    return res.status(400).render('auth/login.njk', {
      error: 'Please press Sign in securely to continue.',
      username,
      redirect
    });
  }
  if (!username || !password) {
    return res.render('auth/login.njk', {
      error: 'Username and password are required.',
      username,
      redirect
    });
  }

  const startedAt = performance.now();
  let outcome = 'error';
  try {
    // 1. Fetch profile by username, email, email prefix, or phone number
    const rawInput = username.trim().toLowerCase();
    const prefix = rawInput.includes('@') ? rawInput.split('@')[0] : rawInput;

    // Normalise Kenyan phone numbers: 0712 345 678 / +254712345678 / 254712345678
    const digits = rawInput.replace(/\D/g, '');
    const phoneVariants = [];
    if (digits.length >= 9) {
      const local = digits.slice(-9); // 712345678
      phoneVariants.push('0' + local, '+254' + local, '254' + local, local);
    }

    const profile = await authQueryOne(
      `SELECT id, role, full_name, username, password_hash,
              totp_enabled, totp_secret, failed_login_attempts,
              locked_until, status, must_change_password, section, profile_completed
       FROM profiles
       WHERE LOWER(username) = $1
          OR LOWER(email) = $1
          OR LOWER(username) = $2
          OR ($3::text IS NOT NULL AND regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = $3)`,
      [rawInput, prefix, phoneVariants.length ? digits.slice(-9) : null]
    );

    if (!profile) {
      return res.render('auth/login.njk', {
        error: 'Invalid username or password.',
        username,
        redirect
      });
    }

    // 2. Check account status
    if (profile.status !== 'active') {
      return res.render('auth/login.njk', {
        error: 'This account has been deactivated. Contact administration.',
        username,
        redirect
      });
    }

    // 3. Check lockout
    if (profile.locked_until && new Date(profile.locked_until) > new Date()) {
      return res.render('auth/login.njk', {
        error: 'Account temporarily locked due to too many failed attempts. Try again later.',
        username,
        redirect
      });
    }

    // 4. Verify password using pg crypt()
    const pwResult = await authQueryOne(
      `SELECT (password_hash = crypt($1, password_hash)) AS valid
       FROM profiles WHERE id = $2`,
      [password, profile.id]
    );

    if (!pwResult || !pwResult.valid) {
      // Increment failed attempts
      const newAttempts = (profile.failed_login_attempts || 0) + 1;
      if (newAttempts >= 5) {
        await authQuery(
          `UPDATE profiles
           SET failed_login_attempts = $1,
               locked_until = NOW() + interval '15 minutes'
           WHERE id = $2`,
          [newAttempts, profile.id]
        );
      } else {
        await authQuery(
          `UPDATE profiles SET failed_login_attempts = $1 WHERE id = $2`,
          [newAttempts, profile.id]
        );
      }

      // Failed attempts feed the developer dashboard's 24-hour counter.
      // Use the privileged connection: there is no authenticated principal yet.
      await authQuery(
        `INSERT INTO audit_log (actor_id, action, table_name, record_id, after_data)
         VALUES ($1, 'FAILED_LOGIN', 'profiles', $2, $3)`,
        [profile.id, profile.id, JSON.stringify({ failed_attempts: newAttempts })]
      );

      return res.render('auth/login.njk', {
        error: 'Invalid username or password.',
        username,
        redirect
      });
    }

    // 5. Successful password — reset failed attempts
    await authQuery(
      `UPDATE profiles
       SET failed_login_attempts = 0, locked_until = NULL
       WHERE id = $1`,
      [profile.id]
    );

    const acknowledgement = await authQueryOne(
      `SELECT notice_version
       FROM privacy_notice_acknowledgements
       WHERE profile_id = $1 AND notice_version = $2`,
      [profile.id, PRIVACY_NOTICE_VERSION]
    );

    // Rotate the session identifier after authentication to prevent fixation.
    await new Promise((resolve, reject) => req.session.regenerate((err) => err ? reject(err) : resolve()));
    req.session.user = {
      id: profile.id,
      role: profile.role,
      full_name: profile.full_name,
      username: profile.username,
      section: profile.section || null,
      totp_enabled: Boolean(profile.totp_enabled && profile.totp_secret),
      totp_verified: !TWO_FA_ROLES.includes(profile.role),
      must_change_password: Boolean(profile.must_change_password),
      privacy_notice_version: acknowledgement?.notice_version || null
    };
    req.session.afterLoginRedirect = safeLoginRedirect(redirect);
    const wantsJson = String(req.get('accept') || '').includes('application/json');
    const destination = getPostAuthDestination(req);
    const message = destination === '/privacy/accept'
      ? 'Password accepted. Review and acknowledge the privacy notice to continue.'
      : destination === '/accounts/change-password'
        ? 'Password accepted. Change your temporary password to continue.'
        : destination === '/verify-2fa' || destination === '/setup-2fa'
          ? 'Password accepted. Continue with two-factor authentication.'
          : 'You have signed in successfully.';
    if (wantsJson) return res.json({ success: true, redirect: destination, message });
    return res.redirect(destination);

  } catch (err) {
    console.error('Login error:', err);
    return res.render('auth/login.njk', {
      error: 'An unexpected error occurred. Please try again.',
      username,
      redirect
    });
  }
});

// ---------------------------------------------------------------------------
// GET /verify-2fa
// ---------------------------------------------------------------------------
router.get('/verify-2fa', requireAuth, (req, res) => {
  if (!TWO_FA_ROLES.includes(req.session.user.role)) {
    return res.redirect(getPostAuthDestination(req));
  }
  if (req.session.user.totp_verified) {
    return res.redirect(getPostAuthDestination(req));
  }
  res.set('Cache-Control', 'no-store');
  res.render('auth/verify-2fa.njk', { error: null });
});

// ---------------------------------------------------------------------------
// POST /reset-2fa - Re-enrol only after confirming the account password.
// The old secret remains active until the replacement code is verified.
// ---------------------------------------------------------------------------
router.post('/reset-2fa', requireAuth, twoFactorResetLimiter, async (req, res, next) => {
  const user = req.session.user;
  if (!TWO_FA_ROLES.includes(user.role) || user.totp_verified || !user.totp_enabled) {
    return res.status(403).render('error.njk', {
      title: 'Authenticator reset unavailable',
      message: 'Sign in again before changing your authenticator.',
      code: 403
    });
  }

  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!password) {
    return res.status(400).render('auth/verify-2fa.njk', {
      error: 'Enter your account password to continue.'
    });
  }

  const startedAt = performance.now();
  let outcome = 'error';
  try {
    const profile = await authQueryOne(
      'SELECT password_hash FROM profiles WHERE id = $1 AND status = $2',
      [user.id, 'active']
    );
    const passwordResult = profile && await authQueryOne(
      'SELECT ($1 = crypt($2, $1)) AS valid',
      [profile.password_hash, password]
    );
    if (!passwordResult?.valid) {
      outcome = 'password_invalid';
      return res.status(401).render('auth/verify-2fa.njk', {
        error: 'Password was not accepted. Please try again.'
      });
    }

    const secret = new OTPAuth.Secret({ size: 20 });
    const totp = new OTPAuth.TOTP({
      issuer: 'Mary Royal School',
      label: user.username,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret
    });

    req.session.pendingTotpSecret = secret.base32;
    req.session.totpResetAuthorizedAt = Date.now();
    const qrDataUrl = await QRCode.toDataURL(totp.toString());
    outcome = 'success';
    res.set('Cache-Control', 'no-store');
    return res.render('auth/setup-2fa.njk', {
      qrDataUrl,
      secretKey: secret.base32,
      resetMode: true,
      error: null
    });
  } catch (err) {
    return next(err);
  } finally {
    metric('auth.totp_reset.started', 1, { outcome });
    metric('auth.totp_reset.duration_ms', performance.now() - startedAt, { outcome });
  }
});

// ---------------------------------------------------------------------------
// POST /verify-2fa
// ---------------------------------------------------------------------------
router.post('/verify-2fa', requireAuth, twoFactorLimiter, async (req, res) => {
  const { token } = req.body;
  const userId = req.session.user.id;

  if (!token || token.length !== 6) {
    return res.render('auth/verify-2fa.njk', {
      error: 'Please enter a valid 6-digit code.'
    });
  }

  try {
    const profile = await queryOne(
      `SELECT totp_secret FROM profiles WHERE id = $1`,
      [userId]
    );

    if (!profile || !profile.totp_secret) {
      return res.redirect('/setup-2fa');
    }

    const totp = new OTPAuth.TOTP({
      issuer: 'Mary Royal School',
      label: req.session.user.username,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(decryptTotpSecret(profile.totp_secret))
    });

    const delta = totp.validate({ token: token.trim(), window: 1 });

    if (delta === null) {
      return res.render('auth/verify-2fa.njk', {
        error: 'Invalid code. Please try again.'
      });
    }

    delete req.session.pendingTotpSecret;
    delete req.session.totpResetAuthorizedAt;
    // Upgrade legacy plaintext TOTP secrets in place after a successful proof.
    if (!isEncryptedTotpSecret(profile.totp_secret)) {
      await query('UPDATE profiles SET totp_secret = $1 WHERE id = $2', [encryptTotpSecret(profile.totp_secret), userId]);
    }

    req.session.user.totp_verified = true;
    return res.redirect(getPostAuthDestination(req));

  } catch (err) {
    console.error('2FA verify error:', err);
    return res.render('auth/verify-2fa.njk', {
      error: 'Verification failed. Please try again.'
    });
  }
});

// ---------------------------------------------------------------------------
// GET /setup-2fa
// ---------------------------------------------------------------------------
router.get('/setup-2fa', requireAuth, async (req, res) => {
  if (!TWO_FA_ROLES.includes(req.session.user.role)) {
    return res.redirect(getPostAuthDestination(req));
  }

  const resetAuthorizedAt = req.session.totpResetAuthorizedAt;
  const resetMode = Number.isFinite(resetAuthorizedAt)
    && Date.now() - resetAuthorizedAt < 10 * 60 * 1000;
  if (req.session.user.totp_verified && req.session.user.totp_enabled) {
    return res.redirect('/dashboard');
  }
  if (req.session.user.totp_enabled && !resetMode) {
    delete req.session.pendingTotpSecret;
    delete req.session.totpResetAuthorizedAt;
    return res.redirect('/verify-2fa');
  }
  if (resetAuthorizedAt && !resetMode) {
    delete req.session.pendingTotpSecret;
    delete req.session.totpResetAuthorizedAt;
    return res.redirect('/verify-2fa');
  }

  try {
    res.set('Cache-Control', 'no-store');
    const secret = resetMode
      ? OTPAuth.Secret.fromBase32(req.session.pendingTotpSecret)
      : new OTPAuth.Secret({ size: 20 });
    const totp = new OTPAuth.TOTP({
      issuer: 'Mary Royal School',
      label: req.session.user.username,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret
    });

    const otpauthUrl = totp.toString();
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl);

    // Store the secret temporarily in session for verification
    req.session.pendingTotpSecret = secret.base32;

    res.render('auth/setup-2fa.njk', {
      qrDataUrl,
      secretKey: secret.base32,
      resetMode,
      error: null
    });
  } catch (err) {
    console.error('2FA setup error:', err);
    res.render('auth/setup-2fa.njk', {
      error: 'Failed to generate QR code. Please try again.'
    });
  }
});

// ---------------------------------------------------------------------------
// POST /setup-2fa
// ---------------------------------------------------------------------------
router.post('/setup-2fa', requireAuth, twoFactorLimiter, async (req, res) => {
  const { token } = req.body;
  const userId = req.session.user.id;
  const pendingSecret = req.session.pendingTotpSecret;
  const resetAuthorizedAt = req.session.totpResetAuthorizedAt;
  const resetMode = Number.isFinite(resetAuthorizedAt)
    && Date.now() - resetAuthorizedAt < 10 * 60 * 1000;

  if (req.session.user.totp_enabled && !resetMode) {
    delete req.session.pendingTotpSecret;
    delete req.session.totpResetAuthorizedAt;
    return res.redirect('/verify-2fa');
  }
  if (!pendingSecret) {
    return res.redirect('/setup-2fa');
  }

  if (!token || token.length !== 6) {
    // Re-generate QR for redisplay
    try {
      const totp = new OTPAuth.TOTP({
        issuer: 'Mary Royal School',
        label: req.session.user.username,
        algorithm: 'SHA1',
        digits: 6,
        period: 30,
        secret: OTPAuth.Secret.fromBase32(pendingSecret)
      });
      const qrDataUrl = await QRCode.toDataURL(totp.toString());
      return res.render('auth/setup-2fa.njk', {
        qrDataUrl,
        secretKey: pendingSecret,
        resetMode,
        error: 'Please enter a valid 6-digit code.'
      });
    } catch {
      return res.redirect('/setup-2fa');
    }
  }

  try {
    const totp = new OTPAuth.TOTP({
      issuer: 'Mary Royal School',
      label: req.session.user.username,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(pendingSecret)
    });

    const delta = totp.validate({ token: token.trim(), window: 1 });

    if (delta === null) {
      const qrDataUrl = await QRCode.toDataURL(totp.toString());
      return res.render('auth/setup-2fa.njk', {
        qrDataUrl,
        secretKey: pendingSecret,
        resetMode,
        error: 'Invalid code. Please scan the QR code and try again.'
      });
    }

    // Save the secret to the database and enable 2FA
    await authQuery(
      `UPDATE profiles
       SET totp_secret = $1, totp_enabled = TRUE
       WHERE id = $2`,
      [encryptTotpSecret(pendingSecret), userId]
    );

    if (resetMode) {
      await authQuery(
        `INSERT INTO audit_log (actor_id, action, table_name, record_id, after_data)
         VALUES ($1, 'RESET_TOTP', 'profiles', $1, $2)`,
        [userId, JSON.stringify({ totp_enabled: true })]
      );
    }

    delete req.session.pendingTotpSecret;
    delete req.session.totpResetAuthorizedAt;
    req.session.user.totp_enabled = true;
    req.session.user.totp_verified = true;
    return res.redirect(getPostAuthDestination(req));

  } catch (err) {
    console.error('2FA setup verification error:', err);
    return res.redirect('/setup-2fa');
  }
});

// ---------------------------------------------------------------------------
// POST /logout
// ---------------------------------------------------------------------------
router.post('/logout', (req, res, next) => {
  const expired = req.body?.reason === 'idle';
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie('connect.sid', { path: '/' });
    return res.redirect(303, expired ? '/login?expired=1' : '/login');
  });
});

// ---------------------------------------------------------------------------
// Root redirect
// ---------------------------------------------------------------------------
router.get('/', (req, res) => {
  if (req.session?.user) return res.redirect('/dashboard');
  res.redirect('/login');
});

module.exports = router;
