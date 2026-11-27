/**
 * Password resets for staff and learner/parent accounts.
 * Acting-role matrix is enforced on the server; a hidden button is not a permission.
 * The temporary password is shown exactly once and is never stored or logged in plain text.
 */
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { authQuery, authQueryOne } = require('../db/connection');
const { requireAuth, requireRole, logAudit } = require('../middleware/auth');
const { normalizeUsername, isUsernameConflict } = require('../lib/usernames');

const RESET_MATRIX = {
  developer: null, // any role except Director
  director: null,  // any role except Developer
  head_teacher: [
    'teacher', 'senior_teacher', 'deputy', 'non_teaching_staff',
    'secretary', 'accountant', 'learner', 'parent'
  ]
};

function mayReset(actorRole, targetRole) {
  if (actorRole === 'developer') return targetRole !== 'director';
  if (actorRole === 'director') return targetRole !== 'developer';
  if (actorRole === 'head_teacher') return RESET_MATRIX.head_teacher.includes(targetRole);
  return false;
}

function deny(res, message) {
  return res.status(403).render('error.njk', { title: 'Access Denied', code: 403, message });
}

// ---------------------------------------------------------------------------
// POST /accounts/:userId/reset-password
// ---------------------------------------------------------------------------
router.post('/:userId/reset-password', requireAuth, async (req, res, next) => {
  try {
    const actor = req.session.user;
    const target = await authQueryOne(
      'SELECT id, role, full_name, username, email FROM profiles WHERE id = $1',
      [req.params.userId]
    );
    if (!target) {
      return res.status(404).render('error.njk', {
        title: 'Account not found', code: 404,
        message: 'That account does not exist. Return to the directory and choose another account.'
      });
    }
    if (!mayReset(actor.role, target.role)) {
      return deny(res, `Your role (${actor.role.replace(/_/g, ' ')}) cannot reset passwords for ${target.role.replace(/_/g, ' ')} accounts.`);
    }

    const recent = await authQueryOne(
      `SELECT COUNT(*)::int AS count FROM audit_log
       WHERE actor_id = $1 AND action = 'RESET_PASSWORD'
         AND created_at > NOW() - INTERVAL '24 hours'`,
      [actor.id]
    );
    if (recent.count >= 5) {
      return res.status(429).render('error.njk', {
        title: 'Reset limit reached', code: 429,
        message: 'You have used the maximum of 5 password resets in the last 24 hours. Try again later.'
      });
    }

    // 16 URL-safe characters, generated server-side, never written to the database.
    const temporaryPassword = crypto.randomBytes(12).toString('base64url');
    const hashed = await authQueryOne(
      'SELECT crypt($1, gen_salt(\'bf\')) AS hash', [temporaryPassword]
    );
    await authQuery(
      `UPDATE profiles
       SET password_hash = $1, must_change_password = TRUE,
           failed_login_attempts = 0, locked_until = NULL, updated_at = NOW()
       WHERE id = $2`,
      [hashed.hash, target.id]
    );

    // End every existing session for the target immediately.
    await authQuery(`DELETE FROM "session" WHERE sess->'user'->>'id' = $1`, [target.id]);

    await logAudit(actor.id, 'RESET_PASSWORD', 'profiles', target.id, null, {
      target_user_id: target.id,
      target_role: target.role,
      target_username: target.username,
      temporary_password_length: temporaryPassword.length
    });

    return res.render('auth/password-reset-result.njk', {
      title: 'Password reset',
      targetName: target.full_name,
      temporaryPassword,
      flash_success: `Password reset for ${target.full_name}.`
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Parent account creation (Director only; temporary credentials are shown once).
// ---------------------------------------------------------------------------
router.get('/new-parent', requireAuth, requireRole('director'), (req, res) => {
  res.render('auth/create-parent.njk', { title: 'Create parent account', errors: [], data: {} });
});

// Learner-name autocomplete for parent linking (local data only).
router.get('/learners/search', requireAuth, requireRole('director'), async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return res.json([]);
    const rows = await authQuery(
      `SELECT admission_no, full_name FROM learners
       WHERE status='active' AND (full_name ILIKE $1 OR admission_no ILIKE $1)
       ORDER BY full_name ASC LIMIT 10`, [`%${q}%`]
    );
    res.json(rows.rows);
  } catch (err) { next(err); }
});

router.post('/new-parent', requireAuth, requireRole('director'), async (req, res, next) => {
  try {
    const { full_name, phone, email, username, admission_no, relationship } = req.body;
    const errors = [];
    if (!full_name?.trim()) errors.push('Full name is required.');
    if (!phone?.trim() && !email?.trim()) errors.push('Phone number or email is required.');
    const cleanUsername = normalizeUsername(username || `parent-${Date.now().toString(36)}`);
    const existing = await authQueryOne(
      'SELECT id FROM profiles WHERE LOWER(BTRIM(username))=$1',
      [cleanUsername]
    );
    if (existing) errors.push(`Username "${cleanUsername}" has already been taken. Choose another.`);

    let learner = null;
    if (admission_no?.trim()) {
      learner = await authQueryOne('SELECT id, full_name FROM learners WHERE admission_no=$1', [admission_no.trim()]);
      if (!learner) errors.push(`No learner found with admission number "${admission_no.trim()}".`);
    }
    if (errors.length) {
      return res.status(400).render('auth/create-parent.njk', {
        title: 'Create parent account', errors, data: req.body
      });
    }

    const temporaryPassword = crypto.randomBytes(12).toString('base64url');
    const hashed = await authQueryOne('SELECT crypt($1, gen_salt(\'bf\')) AS hash', [temporaryPassword]);
    let profile;
    try {
      profile = await authQueryOne(
        `INSERT INTO profiles (role, full_name, username, password_hash, email, phone, status, must_change_password)
         VALUES ('parent', $1, $2, $3, $4, $5, 'active', TRUE) RETURNING id`,
        [full_name.trim(), cleanUsername, hashed.hash, email?.trim() || null, phone?.trim() || null]
      );
    } catch (error) {
      if (!isUsernameConflict(error)) throw error;
      return res.status(400).render('auth/create-parent.njk', {
        title: 'Create parent account',
        errors: [`Username "${cleanUsername}" has already been taken. Choose another.`],
        data: req.body
      });
    }
    const guardian = await authQueryOne(
      `INSERT INTO guardians (full_name, phone, email, relationship, user_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [full_name.trim(), phone?.trim() || null, email?.trim() || null, relationship?.trim() || 'Guardian', profile.id]
    );
    if (learner) {
      await authQuery(
        'INSERT INTO learner_guardians (learner_id, guardian_id, is_primary) VALUES ($1,$2,TRUE)',
        [learner.id, guardian.id]
      );
    }
    await logAudit(req.session.user.id, 'CREATE_PARENT_ACCOUNT', 'profiles', profile.id, null, {
      username: cleanUsername,
      linked_learner_id: learner?.id || null
    });
    return res.render('auth/password-reset-result.njk', {
      title: 'Parent account created',
      targetName: full_name.trim(),
      temporaryPassword,
      flash_success: `Parent account created for ${full_name.trim()}.`
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Change password after a reset (or voluntarily).
// ---------------------------------------------------------------------------
router.get('/change-password', requireAuth, (req, res) => {
  res.render('auth/change-password.njk', {
    title: 'Change password',
    forced: Boolean(req.session.user.must_change_password)
  });
});

router.post('/change-password', requireAuth, async (req, res, next) => {
  try {
    const { current, password, confirm } = req.body;
    const forced = Boolean(req.session.user.must_change_password);
    const renderReject = (message) => res.status(400).render('auth/change-password.njk', {
      title: 'Change password', forced, flash_error: message
    });
    if (!password || password.length < 12) return renderReject('Use at least 12 characters.');
    if (password !== confirm) return renderReject('The two passwords do not match.');

    if (forced) {
      if (!current) return renderReject('Enter the temporary password.');
      if (password === current) return renderReject('Do not reuse the temporary password.');
      const matches = await authQueryOne(
        `SELECT crypt($1, password_hash) = password_hash AS ok FROM profiles WHERE id = $2`,
        [current, req.session.user.id]
      );
      if (!matches || !matches.ok) return renderReject('The temporary password is not correct.');
    }
    const hashed = await authQueryOne(
      'SELECT crypt($1, gen_salt(\'bf\')) AS hash', [password]
    );
    await authQuery(
      `UPDATE profiles SET password_hash = $1, must_change_password = FALSE, updated_at = NOW()
       WHERE id = $2`,
      [hashed.hash, req.session.user.id]
    );
    req.session.user.must_change_password = false;
    await logAudit(req.session.user.id, 'CHANGE_PASSWORD', 'profiles', req.session.user.id, null, {
      reason: 'temporary password replaced'
    });
    res.redirect('/dashboard?success=' + encodeURIComponent('Password changed successfully.'));
  } catch (err) {
    next(err);
  }
});

module.exports = router;
