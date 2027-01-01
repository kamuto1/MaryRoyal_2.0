// Authentication and authorization middleware

const { queryOne, authQuery, markRequestAuditRecorded } = require('../db/connection');
const TWO_FA_ROLES = ['developer', 'director', 'head_teacher', 'accountant'];
const WELFARE_STAFF_ROLES = [
  'teacher', 'senior_teacher', 'deputy', 'head_teacher',
  'director', 'non_teaching_staff', 'secretary', 'accountant'
];

// Require authentication
async function requireAuth(req, res, next) {
  if (!req.session?.user) {
    return res.redirect('/login?redirect=' + encodeURIComponent(req.originalUrl));
  }
  const path = (req.originalUrl || req.path).split('?')[0];
  const isPrivacyAcceptancePage = path === '/privacy/accept';
  if (!req.session.user.privacy_notice_version
      && !isPrivacyAcceptancePage && path !== '/logout') {
    return res.redirect('/privacy/accept');
  }
  // A temporary password must be replaced before any other page is opened.
  // Change-password is mounted under /accounts (see server.js).
  if (req.session.user.must_change_password
      && path !== '/accounts/change-password'
      && !isPrivacyAcceptancePage
      && path !== '/logout'
      && !path.startsWith('/static/')) {
    return res.redirect('/accounts/change-password');
  }
  // Privileged users must complete TOTP before reaching any protected route,
  // not only the dashboard. Complete a forced password change first.
  const user = req.session.user;
  const isTwoFactorPage = path === '/verify-2fa' || path === '/setup-2fa' || path === '/reset-2fa';
  const isPasswordChangePage = path === '/accounts/change-password';
  if (isPrivacyAcceptancePage) return next();
  if (TWO_FA_ROLES.includes(user.role) && !user.totp_verified
      && !isTwoFactorPage && !isPasswordChangePage && path !== '/logout') {
    return res.redirect(user.totp_enabled ? '/verify-2fa' : '/setup-2fa');
  }
  const canEnrollWelfare = !TWO_FA_ROLES.includes(user.role) || user.totp_verified;
  if (WELFARE_STAFF_ROLES.includes(user.role) && canEnrollWelfare && !req.session.welfareAutoEnrolled) {
    try {
      const enrolled = await authQuery(
        `INSERT INTO welfare_members (user_id, enrolled_by, auto_enrolled)
         SELECT p.id, p.id, TRUE
         FROM profiles p
         WHERE p.id = $1 AND p.role = ANY($2::text[]) AND p.status = 'active'
         ON CONFLICT (user_id) DO NOTHING
         RETURNING id`,
        [user.id, WELFARE_STAFF_ROLES]
      );
      if (enrolled.rows.length) {
        await logAudit(user.id, 'AUTO_ENROL_WELFARE', 'welfare_members', enrolled.rows[0].id, null, {
          user_id: user.id,
          role: user.role,
          auto_enrolled: true
        });
      }
      req.session.welfareAutoEnrolled = true;
    } catch (error) {
      return next(error);
    }
  }
  next();
}

function roleAccess(roles, allowDirectorOperationalAccess) {
  return (req, res, next) => {
    if (!req.session?.user) {
      return res.redirect('/login');
    }
    const role = req.session.user.role;
    const deputyEquivalent = role === 'senior_teacher' && roles.includes('deputy');
    const directorHasOperationalAccess = allowDirectorOperationalAccess && role === 'director'
      && roles.some(allowedRole => allowedRole !== 'developer');
    if (!roles.includes(role) && !deputyEquivalent && !directorHasOperationalAccess) {
      // Keep role details out of the response: a denied user only needs to know
      // that access is limited, never which roles are allowed in.
      return res.status(403).render('error.njk', {
        title: 'Access Denied',
        message: "Access limited. You don't have permission to open this page.",
        code: 403
      });
    }
    next();
  };
}

// Require specific roles while preserving the Director's operational access.
function requireRole(...roles) {
  return roleAccess(roles, true);
}

// Use for narrowly scoped routes where the declared allowlist is exhaustive.
function requireExactRole(...roles) {
  return roleAccess(roles, false);
}

// Require 2FA to be completed (for roles that need it)
function require2FA(req, res, next) {
  const user = req.session?.user;
  if (TWO_FA_ROLES.includes(user?.role) && !user.totp_verified) {
    return res.redirect(user.totp_enabled ? '/verify-2fa' : '/setup-2fa');
  }
  next();
}

// Can edit learner profiles
function canEditLearner(req, res, next) {
  const allowed = ['developer', 'secretary', 'head_teacher', 'director'];
  if (!allowed.includes(req.session?.user?.role)) {
    return res.status(403).render('error.njk', {
      title: 'Access Denied',
      message: 'You cannot edit learner profiles.',
      code: 403
    });
  }
  next();
}

// Can view finance
function canViewFinance(req, res, next) {
  const allowed = ['developer', 'director', 'head_teacher', 'accountant', 'secretary'];
  if (!allowed.includes(req.session?.user?.role)) {
    return res.status(403).render('error.njk', {
      title: 'Access Denied',
      message: 'You do not have access to finance.',
      code: 403
    });
  }
  next();
}

// Can manage fee structure (Director & Head Teacher only per Stage E ground rules)
function canManageFees(req, res, next) {
  const allowed = ['director', 'head_teacher'];
  if (!allowed.includes(req.session?.user?.role)) {
    return res.status(403).render('error.njk', {
      title: 'Access Denied',
      message: 'You cannot manage fee structures. Fee structures are editable only by the Director and Head Teacher.',
      code: 403
    });
  }
  next();
}

// Can view payroll/statutory
function canViewPayroll(req, res, next) {
  const allowed = ['director', 'head_teacher', 'accountant'];
  if (!allowed.includes(req.session?.user?.role)) {
    return res.status(403).render('error.njk', {
      title: 'Access Denied',
      message: 'You cannot view payroll information.',
      code: 403
    });
  }
  next();
}

// Audit log helper
async function logAudit(actorId, action, tableName, recordId, beforeData, afterData) {
  const { query } = require('../db/connection');
  await query(
    `INSERT INTO audit_log (actor_id, action, table_name, record_id, before_data, after_data)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [actorId, action, tableName, recordId, 
     beforeData ? JSON.stringify(beforeData) : null,
     afterData ? JSON.stringify(afterData) : null]
  );
  markRequestAuditRecorded();
}

async function hasTeachingAssignment(teacherId, classId, subjectId) {
  if (!teacherId || !classId || !subjectId) return false;
  const assignment = await queryOne(
    `SELECT 1 FROM class_subjects WHERE teacher_id = $1 AND class_id = $2 AND subject_id = $3 LIMIT 1`,
    [teacherId, classId, subjectId]
  );
  return Boolean(assignment);
}

/** Class teachers and subject teachers both get access to a class. */
/** DEC-054: grade-scoped subject allocation for non-class teachers. */
async function hasSubjectGradeAssignment(userId, subjectId, grade) {
  if (!userId || !subjectId || grade == null) return false;
  const row = await queryOne(
    `SELECT 1 FROM teacher_subjects WHERE teacher_id=$1 AND subject_id=$2 AND grade=$3 LIMIT 1`,
    [userId, subjectId, grade]
  );
  return Boolean(row);
}

async function canAccessClass(userId, classId) {
  if (!userId || !classId) return false;
  const row = await queryOne(
    `SELECT 1 FROM classes WHERE id = $1 AND class_teacher_id = $2
     UNION
     SELECT 1 FROM class_subjects WHERE class_id = $1 AND teacher_id = $2
     LIMIT 1`,
    [classId, userId]
  );
  return Boolean(row);
}

// Pagination helper
function paginate(req, pageSize = 25) {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = pageSize;
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

// Input validation helpers
function validateRequired(fields, body) {
  const errors = [];
  for (const field of fields) {
    if (!body[field] || (typeof body[field] === 'string' && !body[field].trim())) {
      errors.push(`${field.replace(/_/g, ' ')} is required.`);
    }
  }
  return errors;
}

function sanitizeString(str) {
  if (!str) return '';
  return String(str).trim();
}

module.exports = {
  requireAuth,
  requireRole,
  requireExactRole,
  require2FA,
  canEditLearner,
  canViewFinance,
  canManageFees,
  canViewPayroll,
  logAudit,
  paginate,
  validateRequired,
  sanitizeString,
  hasTeachingAssignment,
  hasSubjectGradeAssignment,
  canAccessClass
};
