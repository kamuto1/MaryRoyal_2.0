const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { query, queryOne, queryAll, authQuery, authQueryOne } = require('../db/connection');
const { requireAuth, requireRole, logAudit, validateRequired } = require('../middleware/auth');
const { SECTION_KEYS, SECTIONS, sectionOf } = require('../lib/school-sections');
const { normalizeUsername, isUsernameConflict } = require('../lib/usernames');
const { metric } = require('@vercel/functions');

// DEC-054: the Deputy cannot see staff information.
const ALL_STAFF_ROLES = ['developer', 'director', 'head_teacher', 'senior_teacher', 'secretary', 'accountant', 'teacher', 'non_teaching_staff'];
const STATUTORY_ROLES = ['director', 'head_teacher', 'accountant'];
const CREATE_ROLES = ['developer', 'director', 'head_teacher'];
const EDIT_ROLES = ['director'];
const STAFF_ACCOUNT_ROLES = [
  { role: 'teacher', label: 'Teacher' },
  { role: 'senior_teacher', label: 'Senior Teacher' },
  { role: 'head_teacher', label: 'Head Teacher' },
  { role: 'deputy', label: 'Deputy Head Teacher' },
  { role: 'secretary', label: 'Secretary' },
  { role: 'accountant', label: 'Accountant' },
  { role: 'non_teaching_staff', label: 'Non-teaching Staff' }
];

function creatableRolesFor(creatorRole) {
  if (creatorRole === 'developer') return ['director'];
  if (creatorRole === 'director') return STAFF_ACCOUNT_ROLES.map(({ role }) => role);
  if (creatorRole === 'head_teacher') return STAFF_ACCOUNT_ROLES
    .map(({ role }) => role).filter(role => !['head_teacher'].includes(role));
  return [];
}

function roleOptionsFor(creatorRole) {
  const allowed = new Set(creatableRolesFor(creatorRole));
  return creatorRole === 'developer'
    ? [{ role: 'director', label: 'Director' }]
    : STAFF_ACCOUNT_ROLES.filter(option => allowed.has(option.role));
}

// ---------------------------------------------------------------------------
// GET /staff - Staff list. All staff can view.
// ---------------------------------------------------------------------------
router.get('/', requireAuth, requireRole(...ALL_STAFF_ROLES), async (req, res, next) => {
  try {
    const roleFilter = req.query.role || '';
    const search = (req.query.search || '').trim();

    let sql = `
      SELECT p.id, p.full_name, p.username, p.role, p.phone, p.email, p.status, p.created_at,
             sp.basic_salary, sp.kra_pin, sp.nssf_no, sp.sha_no
      FROM profiles p
      LEFT JOIN staff_payroll sp ON p.id = sp.staff_id
      WHERE p.role NOT IN ('learner', 'parent')
    `;
    const params = [];
    let pIdx = 1;

    if (roleFilter) {
      sql += ` AND p.role = $${pIdx}`;
      params.push(roleFilter);
      pIdx++;
    }

    if (search) {
      sql += ` AND (p.full_name ILIKE $${pIdx} OR p.username ILIKE $${pIdx} OR p.email ILIKE $${pIdx})`;
      params.push(`%${search}%`);
      pIdx++;
    }

    sql += ' ORDER BY p.created_at DESC, p.id DESC';

    const staffMembers = await queryAll(sql, params);

    const canViewStatutory = STATUTORY_ROLES.includes(req.session.user.role);
    const canCreate = CREATE_ROLES.includes(req.session.user.role);

    res.render('staff/list.njk', {
      title: 'Staff Directory',
      staff: staffMembers,
      roleFilter,
      search,
      canViewStatutory,
      canCreate,
      flash_success: req.query.created ? 'Staff member created successfully.' : null
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Developer provisions the Director; Director and Head Teacher can provision school staff.
// ---------------------------------------------------------------------------
router.get('/create', requireAuth, requireRole(...CREATE_ROLES), async (req, res, next) => {
  try {
    const classes = await queryAll('SELECT id, name, grade, section FROM classes ORDER BY grade, name');
    const subjects = await queryAll('SELECT id, name FROM subjects ORDER BY name');
    res.render('staff/create.njk', {
      title: 'Add New Staff Member',
      errors: [],
      data: {},
      roleOptions: roleOptionsFor(req.session.user.role),
      classes,
      subjects,
      sections: SECTION_KEYS.map(key => ({ key, label: SECTIONS[key].label, classes: SECTIONS[key].classNames }))
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /staff/create - Create staff account with role + payroll fields
// ---------------------------------------------------------------------------
router.post('/create', requireAuth, requireRole(...CREATE_ROLES), async (req, res, next) => {
  try {
    const {
      full_name,
      username,
      email,
      phone,
      role,
      password,
      kra_pin,
      nssf_no,
      sha_no,
      bank_name,
      bank_account,
      basic_salary,
      class_id,
      section
    } = req.body;

    // The developer provisions the director. The director may provision all
    // school staff; the head teacher may provision operational staff accounts,
    // but cannot create another head teacher or alter the developer/director.
    if (!creatableRolesFor(req.session.user.role).includes(role)) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied', code: 403,
        message: 'Your account cannot create this role.'
      });
    }
    const roleOptions = roleOptionsFor(req.session.user.role);

    const errors = [];
    if (!full_name || !full_name.trim()) errors.push('Full name is required.');
    if (!username || !username.trim()) errors.push('Username is required.');
    if (!role) errors.push('Role is required.');
    const cleanUsername = normalizeUsername(username);

    // A teacher must be placed in one school section. That section decides
    // which classes and timetable they can see.
    const isTeachingRole = ['teacher', 'senior_teacher'].includes(role);
    if (isTeachingRole && !SECTION_KEYS.includes(section)) {
      errors.push('Choose the section for this teacher: Eye Section, Lower Classes, Upper Classes or Junior School (JSS).');
    }

    const allowedRoles = creatableRolesFor(req.session.user.role);
    if (role && !allowedRoles.includes(role)) {
      errors.push('Invalid role selected.');
    }

    // Usernames are case-insensitively unique, matching the database index.
    if (username) {
      const existing = await queryOne(
        'SELECT id FROM profiles WHERE LOWER(BTRIM(username)) = $1',
        [cleanUsername]
      );
      if (existing) {
        errors.push(`Username "${cleanUsername}" has already been taken. Choose another.`);
      }
    }

    const classes = await queryAll('SELECT id, name, grade, section FROM classes ORDER BY grade, name');
    const subjects = await queryAll('SELECT id, name FROM subjects ORDER BY name');
    if (isTeachingRole && class_id) {
      const chosen = classes.find(item => item.id === class_id);
      if (chosen && sectionOf(chosen) !== section) {
        errors.push(`That class belongs to ${SECTIONS[sectionOf(chosen)]?.label || 'another section'}. Choose a class in the teacher's section.`);
      }
    }
    if (errors.length > 0) {
      return res.render('staff/create.njk', {
        title: 'Add New Staff Member',
        errors,
        data: req.body,
        roleOptions,
        classes,
        subjects,
        sections: SECTION_KEYS.map(key => ({ key, label: SECTIONS[key].label, classes: SECTIONS[key].classNames }))
      });
    }

    // A generated password is shown once; the account must change it at login.
    const temporaryPassword = password?.trim() || crypto.randomBytes(12).toString('base64url');
    const hashRes = await queryOne("SELECT crypt($1, gen_salt('bf')) AS hash", [temporaryPassword]);

    // Account creation is an administrative action, not a profile self-edit.
    // The profiles_write RLS policy only permits an HT/Secretary to insert
    // learner rows, so creation uses the audited privileged connection. The
    // role guard above and the audit entry below still apply.
    let newStaff;
    try {
      newStaff = await authQueryOne(
        `INSERT INTO profiles (role, full_name, username, password_hash, email, phone, status, must_change_password, profile_completed, section)
         VALUES ($1, $2, $3, $4, $5, $6, 'active', TRUE, FALSE, $7) RETURNING id`,
        [role, full_name.trim(), cleanUsername, hashRes.hash, email?.trim() || null,
          phone?.trim() || null, isTeachingRole ? section : null]
      );
    } catch (error) {
      if (!isUsernameConflict(error)) throw error;
      errors.push(`Username "${cleanUsername}" has already been taken. Choose another.`);
      return res.status(400).render('staff/create.njk', {
        title: 'Add New Staff Member',
        errors,
        data: req.body,
        roleOptions,
        classes,
        subjects,
        sections: SECTION_KEYS.map(key => ({ key, label: SECTIONS[key].label, classes: SECTIONS[key].classNames }))
      });
    }

    // Assigning a class immediately opens class-teacher privileges: register,
    // learner information, timetable and exam/bulk report-card access.
    if (class_id && ['teacher', 'senior_teacher'].includes(role)) {
      await query('UPDATE classes SET class_teacher_id = $1, updated_at = NOW() WHERE id = $2', [newStaff.id, class_id]);
      await query(
        `INSERT INTO class_subjects (class_id, subject_id, teacher_id)
         SELECT $1, s.id, $2 FROM subjects s
         ON CONFLICT (class_id, subject_id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id, updated_at = NOW()`,
        [class_id, newStaff.id]
      );
    }

    // Subject allocations apply immediately, with or without a class teacher
    // assignment. Grade-scoped rows let a teacher enter marks for the subject
    // in every class of that grade (DEC-054).
    if (['teacher', 'senior_teacher'].includes(role)) {
      const selected = (Array.isArray(req.body.subject_ids) ? req.body.subject_ids : [req.body.subject_ids])
        .filter(Boolean);
      for (const subjectId of selected) {
        if (class_id) {
          await authQuery(
            `INSERT INTO class_subjects (class_id, subject_id, teacher_id)
             VALUES ($1,$2,$3)
             ON CONFLICT (class_id, subject_id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id, updated_at = NOW()`,
            [class_id, subjectId, newStaff.id]
          );
        }
        await authQuery(
          `INSERT INTO teacher_subjects (teacher_id, subject_id, grade)
           SELECT DISTINCT $1::uuid, $2::uuid, c.grade FROM classes c
           JOIN class_subjects cs ON cs.class_id = c.id WHERE cs.subject_id = $2::uuid
           ON CONFLICT (teacher_id, subject_id, grade) DO NOTHING`,
          [newStaff.id, subjectId]
        );
      }
    }

    const staffId = newStaff.id;

    // DEC-054: every staff role is enrolled in welfare automatically.
    const WELFARE_ROLES = ['director', 'head_teacher', 'deputy', 'senior_teacher',
      'teacher', 'non_teaching_staff', 'secretary', 'accountant'];
    if (WELFARE_ROLES.includes(role)) {
      await authQuery(
        `INSERT INTO welfare_members (user_id, enrolled_by, auto_enrolled)
         VALUES ($1, $2, TRUE)
         ON CONFLICT (user_id) DO NOTHING`,
        [staffId, req.session.user.id]
      );
      await logAudit(req.session.user.id, 'AUTO_ENROL_WELFARE', 'welfare_members', staffId, null, {
        user_id: staffId, role, auto_enrolled: true
      });
    }

    // Insert staff payroll if any statutory data provided
    if (kra_pin || nssf_no || sha_no || basic_salary || bank_account) {
      await query(
        `INSERT INTO staff_payroll (staff_id, kra_pin, nssf_no, sha_no, bank_name, bank_account, basic_salary)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          staffId,
          kra_pin?.trim() || null,
          nssf_no?.trim() || null,
          sha_no?.trim() || null,
          bank_name?.trim() || null,
          bank_account?.trim() || null,
          basic_salary ? parseFloat(basic_salary) : null
        ]
      );
    }

    await logAudit(req.session.user.id, 'CREATE_STAFF', 'profiles', staffId, null, {
      full_name,
      username: cleanUsername,
      role
    });

    return res.render('auth/password-reset-result.njk', {
      title: 'Staff account created',
      targetName: full_name.trim(),
      temporaryPassword,
      flash_success: `Account created for ${full_name.trim()}.`
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /staff/:id - Staff profile. Statutory/payroll fields visible only to HT, Director, Accountant, Developer.
// ---------------------------------------------------------------------------
router.get('/:id/edit', requireAuth, requireRole(...EDIT_ROLES), async (req, res, next) => {
  try {
    const staff = await queryOne(
      `SELECT p.id, p.full_name, p.email, p.phone, p.role, p.qualifications,
              p.tsc_number, p.address, p.profile_completed,
              sp.kra_pin, sp.nssf_no, sp.sha_no, sp.bank_name, sp.bank_account, sp.basic_salary
       FROM profiles p
       LEFT JOIN staff_payroll sp ON sp.staff_id = p.id
       WHERE p.id = $1 AND p.role NOT IN ('learner', 'parent')`,
      [req.params.id]
    );
    if (!staff) {
      return res.status(404).render('error.njk', {
        title: 'Not Found', message: 'Staff member not found.', code: 404
      });
    }
    if (staff.role === 'developer') {
      return res.status(403).render('error.njk', {
        title: 'Access Denied', message: 'You cannot edit a developer profile.', code: 403
      });
    }
    res.render('staff/edit.njk', {
      title: `Edit ${staff.full_name}`,
      staff,
      values: staff,
      errors: []
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/edit', requireAuth, requireRole(...EDIT_ROLES), async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  try {
    const staff = await queryOne(
      `SELECT id, full_name, role FROM profiles
       WHERE id = $1 AND role NOT IN ('learner', 'parent')`,
      [req.params.id]
    );
    if (!staff) {
      return res.status(404).render('error.njk', {
        title: 'Not Found', message: 'Staff member not found.', code: 404
      });
    }
    if (staff.role === 'developer') {
      return res.status(403).render('error.njk', {
        title: 'Access Denied', message: 'You cannot edit a developer profile.', code: 403
      });
    }

    const values = {
      full_name: String(req.body.full_name || '').trim(),
      email: String(req.body.email || '').trim(),
      phone: String(req.body.phone || '').trim(),
      qualifications: String(req.body.qualifications || '').trim(),
      tsc_number: String(req.body.tsc_number || '').trim(),
      address: String(req.body.address || '').trim(),
      kra_pin: String(req.body.kra_pin || '').trim(),
      nssf_no: String(req.body.nssf_no || '').trim(),
      sha_no: String(req.body.sha_no || '').trim(),
      bank_name: String(req.body.bank_name || '').trim(),
      bank_account: String(req.body.bank_account || '').trim(),
      basic_salary: String(req.body.basic_salary || '').trim()
    };
    const errors = [];
    if (!values.full_name) errors.push('Full name is required.');
    if (values.full_name.length > 120) errors.push('Full name must be 120 characters or fewer.');
    if (values.email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email) || values.email.length > 254)) {
      errors.push('Enter a valid email address.');
    }
    if (values.phone.length > 32) errors.push('Phone must be 32 characters or fewer.');
    if (values.qualifications.length > 500) errors.push('Qualifications must be 500 characters or fewer.');
    if (values.tsc_number.length > 50) errors.push('TSC number must be 50 characters or fewer.');
    if (values.address.length > 300) errors.push('Address must be 300 characters or fewer.');
    if (values.kra_pin.length > 32 || values.nssf_no.length > 50 || values.sha_no.length > 50) {
      errors.push('Statutory numbers exceed the allowed length.');
    }
    if (values.bank_name.length > 120 || values.bank_account.length > 80) {
      errors.push('Bank details exceed the allowed length.');
    }
    const salary = values.basic_salary ? Number(values.basic_salary) : null;
    if (values.basic_salary && (!Number.isFinite(salary) || salary < 0)) {
      errors.push('Basic salary must be a non-negative number.');
    }

    if (errors.length) {
      return res.status(400).render('staff/edit.njk', {
        title: `Edit ${staff.full_name}`,
        staff,
        values,
        errors
      });
    }

    await authQuery(
      `UPDATE profiles
       SET full_name=$2, email=$3, phone=$4, qualifications=$5, tsc_number=$6,
           address=$7, profile_completed=TRUE, updated_at=NOW()
       WHERE id=$1`,
      [staff.id, values.full_name, values.email || null, values.phone || null,
        values.qualifications || null, values.tsc_number || null, values.address || null]
    );
    await authQuery(
      `INSERT INTO staff_payroll
         (staff_id, kra_pin, nssf_no, sha_no, bank_name, bank_account, basic_salary)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (staff_id) DO UPDATE SET
         kra_pin=EXCLUDED.kra_pin, nssf_no=EXCLUDED.nssf_no, sha_no=EXCLUDED.sha_no,
         bank_name=EXCLUDED.bank_name, bank_account=EXCLUDED.bank_account,
         basic_salary=EXCLUDED.basic_salary, updated_at=NOW()`,
      [staff.id, values.kra_pin || null, values.nssf_no || null, values.sha_no || null,
        values.bank_name || null, values.bank_account || null, salary]
    );
    await logAudit(req.session.user.id, 'EDIT_STAFF_PROFILE', 'profiles', staff.id, null, {
      fields: ['full_name', 'email', 'phone', 'qualifications', 'tsc_number', 'address',
        'kra_pin', 'nssf_no', 'sha_no', 'bank_name', 'bank_account', 'basic_salary']
    });

    outcome = 'success';
    return res.redirect(`/staff/${staff.id}?success=${encodeURIComponent('Staff profile updated.')}`);
  } catch (err) {
    next(err);
  } finally {
    metric('staff.profile_updates', 1, { outcome });
    metric('staff.profile_update.duration_ms', performance.now() - startedAt, { outcome });
  }
});

router.get('/:id', requireAuth, requireRole(...ALL_STAFF_ROLES), async (req, res, next) => {
  try {
    const staffId = req.params.id;

    const staff = await queryOne(
      `SELECT p.id, p.full_name, p.username, p.role, p.phone, p.email, p.status, p.created_at,
              p.profile_completed, p.qualifications, p.tsc_number, p.address, p.photo_path,
              sp.kra_pin, sp.nssf_no, sp.sha_no, sp.bank_name, sp.bank_account, sp.basic_salary,
              sp.allowances, sp.deductions
       FROM profiles p
       LEFT JOIN staff_payroll sp ON p.id = sp.staff_id
       WHERE p.id = $1 AND p.role NOT IN ('learner', 'parent')`,
      [staffId]
    );

    if (!staff) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Staff member not found.', code: 404 });
    }

    // Classes assigned as class teacher
    const classTeacherClasses = await queryAll(
      `SELECT id, name, grade FROM classes WHERE class_teacher_id = $1 ORDER BY grade ASC`,
      [staffId]
    );

    // Subject teaching assignments
    const teachingSubjects = await queryAll(
      `SELECT cs.id, c.name AS class_name, c.grade, s.name AS subject_name, s.code AS subject_code
       FROM class_subjects cs
       JOIN classes c ON cs.class_id = c.id
       JOIN subjects s ON cs.subject_id = s.id
       WHERE cs.teacher_id = $1
       ORDER BY c.grade ASC, s.name ASC`,
      [staffId]
    );

    // Recent leave requests
    const leaveRequests = await queryAll(
      `SELECT id, leave_type, start_date, end_date, reason, status, created_at
       FROM leave_requests
       WHERE staff_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 5`,
      [staffId]
    );

    const canViewStatutory = STATUTORY_ROLES.includes(req.session.user.role)
      || (req.session.user.id === staffId && !['secretary', 'accountant'].includes(req.session.user.role));

    res.render('staff/profile.njk', {
      title: `${staff.full_name} - Staff Profile`,
      staff,
      canViewStatutory,
      canEditProfile: EDIT_ROLES.includes(req.session.user.role) && staff.role !== 'developer',
      classTeacherClasses,
      teachingSubjects,
      leaveRequests,
      flash_success: req.query.success || (req.query.created ? `Staff member ${staff.full_name} created successfully.` : null)
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /staff/:id/complete - fill in the rest of a staff profile (DEC-050).
// ---------------------------------------------------------------------------
router.post('/:id/complete', requireAuth, requireRole(...ALL_STAFF_ROLES), async (req, res, next) => {
  try {
    const staffId = req.params.id;
    const isSelf = req.session.user.id === staffId;
    if (!isSelf && !['director', 'head_teacher', 'secretary'].includes(req.session.user.role)) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied', code: 403,
        message: 'Only the Director, Head Teacher, Secretary or the staff member can complete this profile.'
      });
    }
    const { qualifications, tsc_number, address, kra_pin, nssf_no, sha_no, bank_name, bank_account } = req.body;
    await authQuery(
      `UPDATE profiles SET qualifications=$2, tsc_number=$3, address=$4,
        profile_completed=TRUE, updated_at=NOW() WHERE id=$1`,
      [staffId, qualifications?.trim() || null, tsc_number?.trim() || null, address?.trim() || null]
    );
    if (kra_pin || nssf_no || sha_no || bank_name || bank_account) {
      await authQuery(
        `INSERT INTO staff_payroll (staff_id, kra_pin, nssf_no, sha_no, bank_name, bank_account)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (staff_id) DO UPDATE SET
           kra_pin=EXCLUDED.kra_pin, nssf_no=EXCLUDED.nssf_no, sha_no=EXCLUDED.sha_no,
           bank_name=EXCLUDED.bank_name, bank_account=EXCLUDED.bank_account, updated_at=NOW()`,
        [staffId, kra_pin?.trim() || null, nssf_no?.trim() || null, sha_no?.trim() || null,
          bank_name?.trim() || null, bank_account?.trim() || null]
      );
    }
    await logAudit(req.session.user.id, 'COMPLETE_STAFF_PROFILE', 'profiles', staffId, null, {
      completed: true
    });
    res.redirect(`/staff/${staffId}?success=` + encodeURIComponent('Profile completed.'));
  } catch (err) {
    next(err);
  }
});

module.exports = router;
