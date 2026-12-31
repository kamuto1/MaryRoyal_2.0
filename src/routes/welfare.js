'use strict';

const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll, transaction, authQuery } = require('../db/connection');
const { requireAuth, requireRole, logAudit } = require('../middleware/auth');
const { createNotification, notifyRoles, notifyUsers } = require('../lib/notifications');
const { metric } = require('@vercel/functions');
const { guardWizardSubmission, wizardStepResponse } = require('../lib/wizard-progress');

// ============================================================
// Helpers
// ============================================================

/** Middleware: user must hold the named privilege (checked live in DB) */
function requirePrivilege(priv) {
  return [requireAuth, async (req, res, next) => {
    try {
      const userId = req.session.user.id;
      const row = await queryOne(
        `SELECT 1 FROM user_privileges WHERE user_id = $1 AND privilege = $2 AND revoked_at IS NULL LIMIT 1`,
        [userId, priv]
      );
      const isDirector = req.session.user.role === 'director';
      if (!row && !isDirector) {
        return res.status(403).render('error.njk', {
          title: 'Access Denied',
          message: `You need the '${priv}' privilege to perform this action.`,
          code: 403
        });
      }
      next();
    } catch (err) { next(err); }
  }];
}

/** Middleware: user must be an active welfare member */
async function requireWelfareMember(req, res, next) {
  if (!req.session?.user) return res.redirect('/login');
  try {
    const member = await queryOne(
      `SELECT id FROM welfare_members WHERE user_id = $1 AND active = TRUE`,
      [req.session.user.id]
    );
    if (!member) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied',
        message: 'You must be an active welfare scheme member to perform this action.',
        code: 403
      });
    }
    req.welfareMemberId = member.id;
    next();
  } catch (err) { next(err); }
}

/** Middleware: welfare chair OR director OR head teacher (for director applications) */
async function requireWelfareChairOrDirector(req, res, next) {
  if (!req.session?.user) return res.redirect('/login');
  const user = req.session.user;
  if (user.role === 'director' || user.role === 'head_teacher') return next();
  try {
    const priv = await queryOne(
      `SELECT 1 FROM user_privileges WHERE user_id = $1 AND privilege = 'welfare_chair' AND revoked_at IS NULL LIMIT 1`,
      [user.id]
    );
    if (!priv) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied',
        message: 'You must be the Welfare Chair, Head Teacher, or Director to approve/decline applications.',
        code: 403
      });
    }
    next();
  } catch (err) { next(err); }
}

/** Generate next receipt number: WLF-YYYY-NNNN */
async function nextReceiptNo() {
  const year = new Date().getFullYear();
  const prefix = `WLF-${year}-`;
  const row = await queryOne(
    `SELECT MAX(seq) AS max_seq FROM (
       SELECT CAST(SUBSTRING(receipt_no FROM LENGTH($1)+1) AS INTEGER) AS seq
       FROM welfare_contributions
       WHERE receipt_no LIKE $2
     UNION ALL
       SELECT CAST(SUBSTRING(receipt_no FROM LENGTH($1)+1) AS INTEGER) AS seq
       FROM welfare_repayments
       WHERE receipt_no LIKE $2
     ) sub`,
    [prefix, `${prefix}%`]
  );
  const next = (row?.max_seq || 0) + 1;
  return `${prefix}${String(next).padStart(4, '0')}`;
}

/** Fetch welfare settings as a key→value map (director only context) */
async function getSettings() {
  const rows = await queryAll(`SELECT key, value FROM welfare_settings`);
  return Object.fromEntries(rows.map(r => [r.key, r.value]));
}

/** Settings are director-only under RLS; read them for member-side guidance via the privileged connection. */
async function getSettingsForMember() {
  const res = await authQuery(`SELECT key, value FROM welfare_settings`);
  return Object.fromEntries(res.rows.map(r => [r.key, r.value]));
}

function addMonths(dateValue, months) {
  if (!dateValue) return null;
  const d = new Date(dateValue);
  if (Number.isNaN(d.getTime())) return null;
  d.setMonth(d.getMonth() + months);
  return d.toISOString().split('T')[0];
}

// ============================================================
// GET /welfare — Director dashboard
// ============================================================
router.get('/', requireAuth, requireRole('director'), async (req, res, next) => {
  try {
    const members = await queryAll(
      `SELECT wm.id, wm.enrolled_at, wm.active,
              p.full_name, p.role AS staff_role, p.email,
              enr.full_name AS enrolled_by_name,
              COALESCE(contrib_sum.total, 0) AS total_contributions,
              COALESCE(loan_sum.outstanding, 0) AS outstanding_loan
       FROM welfare_members wm
       JOIN profiles p ON p.id = wm.user_id
       JOIN profiles enr ON enr.id = wm.enrolled_by
       LEFT JOIN (
         SELECT member_id, SUM(amount) AS total FROM welfare_contributions GROUP BY member_id
       ) contrib_sum ON contrib_sum.member_id = wm.id
       LEFT JOIN (
         SELECT wa.member_id, SUM(wl.principal - COALESCE(rep.paid,0)) AS outstanding
         FROM welfare_loans wl
         JOIN welfare_applications wa ON wa.id = wl.application_id
         LEFT JOIN (
           SELECT loan_id, SUM(amount) AS paid FROM welfare_repayments GROUP BY loan_id
         ) rep ON rep.loan_id = wl.id
         WHERE wl.status = 'active'
         GROUP BY wa.member_id
       ) loan_sum ON loan_sum.member_id = wm.id
       ORDER BY p.full_name ASC`
    );

    const applications = await queryAll(
      `SELECT wa.id, wa.type, wa.amount, wa.status, wa.applied_at, wa.purpose,
              p.full_name AS member_name,
              (SELECT COUNT(*) FROM welfare_approvals apr WHERE apr.application_id = wa.id) AS approval_count
       FROM welfare_applications wa
       JOIN welfare_members wm ON wm.id = wa.member_id
       JOIN profiles p ON p.id = wm.user_id
       WHERE wa.status = 'pending'
       ORDER BY wa.applied_at DESC`
    );

    const settings = await getSettings();
    const personalWelfare = await queryOne(
      `SELECT wm.id, COALESCE((SELECT SUM(amount) FROM welfare_contributions WHERE member_id=wm.id),0) AS contributions,
              COALESCE((SELECT SUM(wl.principal-COALESCE(repayments.paid,0)) FROM welfare_loans wl JOIN welfare_applications wa ON wa.id=wl.application_id LEFT JOIN (SELECT loan_id,SUM(amount) AS paid FROM welfare_repayments GROUP BY loan_id) repayments ON repayments.loan_id=wl.id WHERE wa.member_id=wm.id AND wl.status='active'),0) AS loans
       FROM welfare_members wm WHERE wm.user_id=$1`, [req.session.user.id]
    );
    const totalContributions = members.reduce((s, m) => s + parseFloat(m.total_contributions || 0), 0);
    const totalOutstanding = members.reduce((s, m) => s + parseFloat(m.outstanding_loan || 0), 0);

    // All staff not yet enrolled (for the enrol form)
    const eligible = await queryAll(
      `SELECT p.id, p.full_name, p.role
       FROM profiles p
       WHERE p.role IN ('teacher','senior_teacher','deputy','head_teacher','director','non_teaching_staff','secretary','accountant')
         AND p.status = 'active'
         AND NOT EXISTS (SELECT 1 FROM welfare_members wm WHERE wm.user_id = p.id)
       ORDER BY p.full_name ASC`
    );

    // Staff with active record — for privilege management
    const staffWithPrivileges = await queryAll(
      `SELECT p.id, p.full_name, p.role,
              (SELECT json_agg(json_build_object('privilege', up.privilege, 'id', up.id))
               FROM user_privileges up
               WHERE up.user_id = p.id AND up.revoked_at IS NULL) AS privileges
       FROM profiles p
       WHERE p.role IN ('teacher','senior_teacher','deputy','head_teacher','director','non_teaching_staff','secretary','accountant')
         AND p.status = 'active'
       ORDER BY p.full_name ASC`
    );

    const recentContributions = await queryAll(
      `SELECT wc.id, wc.amount, wc.month, wc.receipt_no, wc.recorded_at,
              p.full_name AS member_name
       FROM welfare_contributions wc
       JOIN welfare_members wm ON wm.id = wc.member_id
       JOIN profiles p ON p.id = wm.user_id
       ORDER BY wc.recorded_at DESC
       LIMIT 50`
    );

    res.render('welfare/index.njk', {
      title: 'Welfare Scheme — Director Dashboard',
      members,
      applications,
      settings,
      totalContributions,
      totalOutstanding,
      personalWelfare,
      eligible,
      staffWithPrivileges,
      recentContributions,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) { next(err); }
});

// ============================================================
// GET /welfare/member — Member self-service
// ============================================================
const MEMBER_ROLES = ['teacher','senior_teacher','deputy','head_teacher','director','non_teaching_staff','secretary','accountant'];

router.get('/member', requireAuth, requireRole(...MEMBER_ROLES), async (req, res, next) => {
  try {
    const userId = req.session.user.id;
    const member = await queryOne(
      `SELECT wm.id, wm.enrolled_at, wm.active FROM welfare_members wm WHERE wm.user_id = $1`,
      [userId]
    );

    if (!member) {
      return res.render('welfare/member.njk', {
        title: 'Staff Welfare Scheme',
        member: null,
        contributions: [],
        applications: [],
        loans: [],
        advances: [],
        repayments: [],
        totalContributions: 0,
        outstandingLoan: 0,
        outstandingPrincipal: 0,
        maxAdvance: 3000,
        maxLoan: 0,
        applyReasons: {},
        flash_success: req.query.success || null,
        flash_error: req.query.error || null
      });
    }

    const contributions = await queryAll(
      `SELECT amount, month, receipt_no, recorded_at FROM welfare_contributions
       WHERE member_id = $1 ORDER BY month DESC`,
      [member.id]
    );

    const applications = await queryAll(
      `SELECT wa.id, wa.type, wa.amount, wa.status, wa.applied_at, wa.purpose, wa.decline_reason,
              CASE WHEN wa.type = 'loan' THEN COALESCE(wl.status, wa.status) ELSE wa.status END AS display_status,
              (SELECT json_agg(json_build_object(
                'capacity', apr.capacity, 'decision', apr.decision,
                'reason', apr.reason, 'decided_at', apr.decided_at,
                'approved_by', p2.full_name
              )) FROM welfare_approvals apr JOIN profiles p2 ON p2.id = apr.approved_by
              WHERE apr.application_id = wa.id) AS approvals
       FROM welfare_applications wa
       LEFT JOIN welfare_loans wl ON wl.application_id = wa.id
       WHERE wa.member_id = $1
       ORDER BY wa.applied_at DESC`,
      [member.id]
    );

    const loans = await queryAll(
      `SELECT wl.id, wl.principal, wl.interest_rate, wl.term_months, wl.monthly_instalment,
              wl.disbursed_at, wl.status, wa.applied_at,
              COALESCE(rep.paid, 0) AS total_paid,
              wl.principal - COALESCE(rep.paid, 0) AS balance
       FROM welfare_loans wl
       JOIN welfare_applications wa ON wa.id = wl.application_id
       LEFT JOIN (SELECT loan_id, SUM(amount) AS paid FROM welfare_repayments GROUP BY loan_id) rep ON rep.loan_id = wl.id
       WHERE wa.member_id = $1
       ORDER BY wl.disbursed_at DESC NULLS LAST`,
      [member.id]
    );

    // Approved advances are "active" until the recorder settles them; the scheme
    // has no separate advance repayment ledger (DEC-014).
    const advances = await queryAll(
      `SELECT wa.id, wa.amount, wa.applied_at, wa.purpose
       FROM welfare_applications wa
       WHERE wa.member_id = $1 AND wa.type = 'advance' AND wa.status = 'approved'
       ORDER BY wa.applied_at DESC`,
      [member.id]
    );

    const repayments = await queryAll(
      `SELECT wr.id, wr.amount, wr.paid_at, wr.receipt_no, wr.loan_id,
              p.full_name AS recorded_by_name
       FROM welfare_repayments wr
       JOIN welfare_loans wl ON wl.id = wr.loan_id
       JOIN welfare_applications wa ON wa.id = wl.application_id
       LEFT JOIN profiles p ON p.id = wr.recorded_by
       WHERE wa.member_id = $1
       ORDER BY wr.paid_at DESC, wr.receipt_no DESC`,
      [member.id]
    );

    const totalContributions = contributions.reduce((s, c) => s + parseFloat(c.amount || 0), 0);
    const outstandingPrincipal = loans
      .filter(l => l.status === 'active')
      .reduce((s, l) => s + parseFloat(l.principal || 0), 0);
    const outstandingLoan = loans
      .filter(l => l.status === 'active')
      .reduce((s, l) => s + parseFloat(l.balance || 0), 0);

    const settings = await getSettingsForMember();
    const maxAdvance = parseFloat(settings.max_advance_kes || '3000');
    const maxPct = parseFloat(settings.loan_max_pct_contributions || '60') / 100;
    const maxLoan = Math.max(0, Math.round((totalContributions * maxPct - outstandingPrincipal) * 100) / 100);

    const applyReasons = {};
    if (advances.length > 0) {
      applyReasons.advance = 'You already have an outstanding advance. Repay it before applying for another.';
    } else {
      applyReasons.advance = `Advances are limited to KES ${maxAdvance.toLocaleString()} and only one may be outstanding at a time.`;
    }
    if (!settings.loan_interest_rate) {
      applyReasons.loan = 'Loans are unavailable: the Director has not set the loan interest rate yet.';
    } else if (maxLoan <= 0) {
      applyReasons.loan = 'Your loan limit is KES 0 because 60% of your contributions minus your outstanding loan principal is zero or less.';
    } else {
      applyReasons.loan = `Loans are limited to 60% of your total contributions (KES ${totalContributions.toLocaleString()}) minus outstanding principal.`;
    }

    const enrichedLoans = loans.map(l => {
      const paid = parseFloat(l.total_paid || 0);
      const instalment = parseFloat(l.monthly_instalment || 0);
      const balance = parseFloat(l.balance || 0);
      const term = parseInt(l.term_months, 10) || 12;
      const instalmentsPaid = instalment > 0 ? Math.floor(paid / instalment) : 0;
      const nextNo = Math.min(instalmentsPaid + 1, term);
      const base = l.disbursed_at || l.applied_at;
      return {
        ...l,
        next_instalment: nextNo,
        next_instalment_amount: Math.min(instalment, balance),
        next_instalment_date: addMonths(base, nextNo),
        final_due_date: addMonths(base, term)
      };
    });

    const enrichedAdvances = advances.map(a => ({
      ...a,
      balance: parseFloat(a.amount || 0),
      next_instalment_amount: parseFloat(a.amount || 0),
      next_instalment_date: addMonths(a.applied_at, 1)
    }));

    res.render('welfare/member.njk', {
      title: 'Staff Welfare Scheme — My Account',
      member,
      contributions,
      applications,
      loans: enrichedLoans,
      advances: enrichedAdvances,
      repayments,
      totalContributions,
      outstandingLoan,
      outstandingPrincipal,
      maxAdvance,
      maxLoan,
      applyReasons,
      settings,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) { next(err); }
});

router.get('/member/status', requireAuth, requireRole(...MEMBER_ROLES), requireWelfareMember, async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';

  try {
    const applications = await queryAll(
      `SELECT wa.id,
              CASE WHEN wa.type = 'loan' THEN COALESCE(wl.status, wa.status) ELSE wa.status END AS status
       FROM welfare_applications wa
       LEFT JOIN welfare_loans wl ON wl.application_id = wa.id
       WHERE wa.member_id = $1
       ORDER BY wa.applied_at DESC`,
      [req.welfareMemberId]
    );
    outcome = 'success';
    res.set('Cache-Control', 'no-store').json({ applications });
  } catch (err) {
    next(err);
  } finally {
    metric('welfare.member_status.polled', 1, { outcome });
    metric('welfare.member_status.duration_ms', performance.now() - startedAt, { outcome });
  }
});

// ============================================================
// GET /welfare/settings — Director settings panel
// ============================================================
router.get('/settings', requireAuth, requireRole('director'), async (req, res, next) => {
  try {
    const settings = await getSettings();
    res.render('welfare/settings.njk', {
      title: 'Welfare Settings',
      settings,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) { next(err); }
});

// ============================================================
// POST /welfare/settings — Update a setting
// ============================================================
router.post('/settings', requireAuth, requireRole('director'), async (req, res, next) => {
  try {
    const { key, value } = req.body;
    const allowedKeys = ['max_advance_kes','max_advance_outstanding','loan_interest_rate','loan_term_months','loan_max_pct_contributions'];
    if (!allowedKeys.includes(key)) {
      return res.redirect('/welfare/settings?error=' + encodeURIComponent('Unknown setting key.'));
    }
    const finalValue = (value === '' || value === null || value === undefined) ? null : String(value).trim();
    await query(
      `UPDATE welfare_settings SET value = $1, updated_by = $2, updated_at = NOW() WHERE key = $3`,
      [finalValue, req.session.user.id, key]
    );
    await logAudit(req.session.user.id, 'UPDATE', 'welfare_settings', key, null, { key, value: finalValue });
    res.redirect('/welfare/settings?success=' + encodeURIComponent(`Setting '${key}' updated.`));
  } catch (err) { next(err); }
});

// ============================================================
// GET /welfare/approvals — Approvals queue
// ============================================================
const APPROVALS_ROLES = ['director','head_teacher','teacher','senior_teacher','deputy','non_teaching_staff','secretary','accountant'];

router.get('/approvals', requireAuth, requireWelfareChairOrDirector, async (req, res, next) => {
  try {
    const user = req.session.user;
    // Filter: only director, head_teacher, or welfare_chair holders
    const isDirector = user.role === 'director';
    const isHeadTeacher = user.role === 'head_teacher';
    let isChair = false;
    if (!isDirector && !isHeadTeacher) {
      const priv = await queryOne(
        `SELECT 1 FROM user_privileges WHERE user_id = $1 AND privilege = 'welfare_chair' AND revoked_at IS NULL LIMIT 1`,
        [user.id]
      );
      if (!priv) {
        return res.status(403).render('error.njk', {
          title: 'Access Denied',
          message: 'Only the Welfare Chair, Head Teacher, or Director can view the approvals queue.',
          code: 403
        });
      }
      isChair = true;
    }

    const applications = await queryAll(
      `SELECT wa.id, wa.type, wa.amount, wa.status, wa.applied_at, wa.purpose,
              p.full_name AS member_name, p.role AS member_role,
              p.id AS member_user_id,
              COALESCE(contrib_sum.total, 0) AS total_contributions,
              COALESCE(loan_sum.outstanding_principal, 0) AS outstanding_loan_principal,
              COALESCE(loan_sum.outstanding_balance, 0) AS outstanding_loan_balance,
              (SELECT json_agg(json_build_object(
                'principal', wl2.principal, 'balance', wl2.principal - COALESCE(rep2.paid,0),
                'status', wl2.status
              ) ORDER BY wl2.disbursed_at DESC NULLS LAST)
               FROM welfare_loans wl2
               JOIN welfare_applications wa3 ON wa3.id = wl2.application_id
               LEFT JOIN (SELECT loan_id, SUM(amount) AS paid FROM welfare_repayments GROUP BY loan_id) rep2 ON rep2.loan_id = wl2.id
               WHERE wa3.member_id = wa.member_id) AS existing_loans,
              (SELECT json_agg(json_build_object(
                'capacity', apr.capacity, 'decision', apr.decision,
                'reason', apr.reason, 'decided_at', apr.decided_at,
                'approved_by', p2.full_name
              )) FROM welfare_approvals apr JOIN profiles p2 ON p2.id = apr.approved_by
              WHERE apr.application_id = wa.id) AS approvals
       FROM welfare_applications wa
       JOIN welfare_members wm ON wm.id = wa.member_id
       JOIN profiles p ON p.id = wm.user_id
       LEFT JOIN (
         SELECT member_id, SUM(amount) AS total FROM welfare_contributions GROUP BY member_id
       ) contrib_sum ON contrib_sum.member_id = wa.member_id
       LEFT JOIN (
         SELECT wa2.member_id,
                SUM(wl.principal) AS outstanding_principal,
                SUM(wl.principal - COALESCE(rep.paid,0)) AS outstanding_balance
         FROM welfare_loans wl
         JOIN welfare_applications wa2 ON wa2.id = wl.application_id
         LEFT JOIN (SELECT loan_id, SUM(amount) AS paid FROM welfare_repayments GROUP BY loan_id) rep ON rep.loan_id = wl.id
         WHERE wl.status = 'active'
         GROUP BY wa2.member_id
       ) loan_sum ON loan_sum.member_id = wa.member_id
       WHERE wa.status = 'pending'
       ORDER BY wa.applied_at ASC`
    );

    // Load settings for computing max loan/advance in view
    const settings = await getSettings();
    const schemeTotals = await queryOne(
      `SELECT COALESCE((SELECT SUM(amount) FROM welfare_contributions),0) AS contributions,
              COALESCE((SELECT SUM(wl.principal) FROM welfare_loans wl WHERE wl.status='active'),0) AS active_loan_principal,
              COALESCE((SELECT SUM(wl.principal-COALESCE(repaid.amount,0)) FROM welfare_loans wl
                LEFT JOIN (SELECT loan_id,SUM(amount) AS amount FROM welfare_repayments GROUP BY loan_id) repaid ON repaid.loan_id=wl.id
                WHERE wl.status='active'),0) AS outstanding_loan_balance`
    );
    const ownWelfare = await queryOne(
      `SELECT wm.id,COALESCE(contributions.total,0) AS contributions,COALESCE(loans.balance,0) AS loan_balance
       FROM welfare_members wm
       LEFT JOIN (SELECT member_id,SUM(amount) AS total FROM welfare_contributions GROUP BY member_id) contributions ON contributions.member_id=wm.id
       LEFT JOIN (SELECT wa.member_id,SUM(wl.principal-COALESCE(repaid.amount,0)) AS balance FROM welfare_loans wl
         JOIN welfare_applications wa ON wa.id=wl.application_id
         LEFT JOIN (SELECT loan_id,SUM(amount) AS amount FROM welfare_repayments GROUP BY loan_id) repaid ON repaid.loan_id=wl.id
         WHERE wl.status='active' GROUP BY wa.member_id) loans ON loans.member_id=wm.id
       WHERE wm.user_id=$1 LIMIT 1`, [user.id]
    );

    res.render('welfare/approvals.njk', {
      title: 'Welfare Approvals Queue',
      applications,
      settings,
      isDirector,
      isChair,
      isHeadTeacher,
      schemeTotals,
      ownWelfare,
      currentUserId: user.id,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) { next(err); }
});

// ============================================================
// GET /welfare/record — privilege holder records contributions/repayments
// ============================================================
router.get('/record', requirePrivilege('record_welfare'), async (req, res, next) => {
  try {
    const members = await queryAll(
      `SELECT wm.id, wm.user_id, p.full_name, p.role, p.username
       FROM welfare_members wm JOIN profiles p ON p.id = wm.user_id
       WHERE wm.active = TRUE ORDER BY p.full_name`
    );
    const loans = await queryAll(
      `SELECT wl.id, wl.principal, wl.interest_rate, wl.term_months, wl.status,
              p.full_name AS member_name,
              COALESCE(rep.paid, 0) AS paid
       FROM welfare_loans wl
       JOIN welfare_applications wa ON wa.id = wl.application_id
       JOIN welfare_members wm ON wm.id = wa.member_id
       JOIN profiles p ON p.id = wm.user_id
       LEFT JOIN (SELECT loan_id, SUM(amount) AS paid FROM welfare_repayments GROUP BY loan_id) rep ON rep.loan_id = wl.id
       WHERE wl.status = 'active'
       ORDER BY p.full_name`
    );
    const localDateParts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Nairobi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date()).reduce((parts, part) => {
      if (part.type !== 'literal') parts[part.type] = part.value;
      return parts;
    }, {});
    const currentMonth = `${localDateParts.year}-${localDateParts.month}`;
    const currentDate = `${localDateParts.day}/${localDateParts.month}/${localDateParts.year}`;
    const requestedMemberId = String(req.query.member_id || '');

    res.render('welfare/record.njk', {
      title: 'Record Welfare Contributions',
      members,
      loans,
      selectedMemberId: members.some(member => member.id === requestedMemberId) ? requestedMemberId : '',
      currentMonth,
      currentDate,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) { next(err); }
});

router.post('/contributions/:id/delete', requireAuth, async (req, res, next) => {
  try {
    if (req.session.user.role !== 'director') {
      return res.status(403).render('error.njk', {
        title: 'Access Denied',
        message: 'Only the Director can delete a welfare contribution.',
        code: 403
      });
    }

    const contribution = await queryOne(
      `SELECT wc.id, wc.member_id, wc.amount, wc.month, wc.receipt_no,
              p.full_name AS member_name
       FROM welfare_contributions wc
       JOIN welfare_members wm ON wm.id = wc.member_id
       JOIN profiles p ON p.id = wm.user_id
       WHERE wc.id = $1`,
      [req.params.id]
    );
    if (!contribution) {
      return res.status(404).render('error.njk', {
        title: 'Not Found',
        message: 'Welfare contribution not found.',
        code: 404
      });
    }

    await transaction(async () => {
      await query(`DELETE FROM welfare_contributions WHERE id = $1`, [contribution.id]);
      await logAudit(req.session.user.id, 'DELETE', 'welfare_contributions',
        contribution.id, contribution, null);
    });

    return res.redirect('/welfare?success=' + encodeURIComponent(
      `Contribution ${contribution.receipt_no} for ${contribution.member_name} was deleted.`
    ));
  } catch (err) {
    next(err);
  }
});

// ============================================================
// POST /welfare/contribute — Record a contribution
// ============================================================
router.post('/contribute', requirePrivilege('record_welfare'), async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  try {
    const { member_id, amount, month } = req.body;
    if (!member_id || !amount || !month) {
      outcome = 'validation_error';
      return redirectContribution(req, res, 'error', 'member_id, amount, and month are required.');
    }
    const amt = parseFloat(amount);
    if (isNaN(amt) || amt <= 0) {
      outcome = 'validation_error';
      return redirectContribution(req, res, 'error', 'Amount must be a positive number.');
    }
    // month → first day of month
    const monthDate = new Date(month);
    monthDate.setDate(1);
    const monthStr = monthDate.toISOString().split('T')[0];

    const member = await queryOne(
      `SELECT wm.user_id, p.full_name
       FROM welfare_members wm
       JOIN profiles p ON p.id = wm.user_id
       WHERE wm.id = $1 AND wm.active = TRUE`,
      [member_id]
    );
    if (!member) {
      outcome = 'not_found';
      return redirectContribution(req, res, 'error', 'Choose an active welfare member.');
    }

    const receiptNo = await nextReceiptNo();
    const userId = req.session.user.id;

    await transaction(async (client) => {
      const contrib = await client.query(
        `INSERT INTO welfare_contributions (member_id, amount, month, recorded_by, receipt_no)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [member_id, amt, monthStr, userId, receiptNo]
      );
      await logAudit(userId, 'INSERT', 'welfare_contributions', contrib.rows[0].id, null, {
        member_id, amount: amt, month: monthStr, receipt_no: receiptNo
      });
      await createNotification(
        member.user_id,
        'welfare',
        `A contribution of KES ${amt.toLocaleString()} was recorded for ${monthStr.slice(0, 7)}. Receipt: ${receiptNo}.`
      );
    });

    outcome = 'success';
    return redirectContribution(req, res, 'success', `Contribution recorded for ${member.full_name}. Receipt: ${receiptNo}`);
  } catch (err) {
    if (err.code === '23505') { // unique violation
      outcome = 'conflict';
      return redirectContribution(req, res, 'error', 'A contribution for this member and month already exists.');
    }
    next(err);
  } finally {
    metric('welfare.contributions.recorded', 1, { outcome });
    metric('welfare.contributions.duration_ms', performance.now() - startedAt, { outcome });
  }
});

function redirectContribution(req, res, kind, message) {
  const isDirector = req.session.user.role === 'director';
  const path = isDirector ? '/welfare' : '/welfare/record';
  const anchor = isDirector ? '#contributions' : '#contribution-entry';
  return res.redirect(`${path}?${kind}=${encodeURIComponent(message)}${anchor}`);
}

// ============================================================
// POST /welfare/apply — New application (advance or loan)
// ============================================================
router.post('/apply/validate-step', requireAuth, requireWelfareMember, async (req, res, next) => {
  try {
    const step = String(req.body._wizard_step || '');
    const type = String(req.body.type || '');
    if (step === '1') {
      return ['advance', 'loan'].includes(type)
        ? wizardStepResponse(req, res, 'welfare-application', 1, 3)
        : res.status(400).json({ ok: false, message: 'Choose an advance or loan.' });
    }
    if (step !== '2') return res.status(400).json({ ok: false, message: 'This application step is invalid.' });
    const amount = Number(req.body.amount);
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ ok: false, message: 'Enter an amount greater than zero.' });
    const { pool } = require('../db/connection');
    const settingsRes = await pool.query('SELECT key, value FROM welfare_settings');
    const settings = Object.fromEntries(settingsRes.rows.map(row => [row.key, row.value]));
    if (type === 'advance') {
      const maximum = Number(settings.max_advance_kes || 3000);
      const outstanding = await queryOne(
        `SELECT COUNT(*)::int AS count FROM welfare_applications
         WHERE member_id=$1 AND type='advance' AND status IN ('pending','approved')`,
        [req.welfareMemberId]
      );
      if (amount > maximum) return res.status(400).json({ ok: false, message: `Advances are limited to KES ${maximum.toLocaleString()}.` });
      if (Number(outstanding?.count || 0) >= Number(settings.max_advance_outstanding || 1)) {
        return res.status(400).json({ ok: false, message: 'You already have an outstanding advance.' });
      }
    } else if (type === 'loan') {
      if (!settings.loan_interest_rate) return res.status(400).json({ ok: false, message: 'The Director must configure the loan interest rate before loan applications can proceed.' });
      const [contributions, outstanding] = await Promise.all([
        queryOne('SELECT COALESCE(SUM(amount),0) AS total FROM welfare_contributions WHERE member_id=$1', [req.welfareMemberId]),
        queryOne(`SELECT COALESCE(SUM(wl.principal-COALESCE(rep.paid,0)),0) AS total
          FROM welfare_loans wl JOIN welfare_applications wa ON wa.id=wl.application_id
          LEFT JOIN (SELECT loan_id,SUM(amount) AS paid FROM welfare_repayments GROUP BY loan_id) rep ON rep.loan_id=wl.id
          WHERE wa.member_id=$1 AND wl.status='active'`, [req.welfareMemberId])
      ]);
      const limit = Number(contributions?.total || 0) * Number(settings.loan_max_pct_contributions || 60) / 100 - Number(outstanding?.total || 0);
      if (amount > limit) return res.status(400).json({ ok: false, message: `The amount is above your available loan limit of KES ${Math.max(0, limit).toLocaleString()}.` });
    } else return res.status(400).json({ ok: false, message: 'Choose an advance or loan first.' });
    return wizardStepResponse(req, res, 'welfare-application', 2, 3);
  } catch (error) { return next(error); }
});

router.post('/apply', requireAuth, requireWelfareMember, async (req, res, next) => {
  try {
    const blocked = guardWizardSubmission(req, res, 'welfare-application', 3, '/welfare/member?error=' + encodeURIComponent('Complete each application step before submitting.'), 'redirect');
    if (blocked) return blocked;
    const { type, amount, purpose } = req.body;
    const memberId = req.welfareMemberId;
    const userId = req.session.user.id;

    if (!['advance','loan'].includes(type)) {
      return res.redirect('/welfare/member?error=' + encodeURIComponent('Invalid application type.'));
    }
    const amt = parseFloat(amount);
    if (isNaN(amt) || amt <= 0) {
      return res.redirect('/welfare/member?error=' + encodeURIComponent('Amount must be a positive number.'));
    }

    // Load settings (bypass RLS: settings are read by director only; use direct query but member is reading own row via RLS context)
    // We use queryAll which runs with the user's session context — settings SELECT won't pass RLS for non-directors.
    // So we use a superuser-bypass path: authQuery from connection. But we don't expose authQuery in middleware.
    // Resolution: settings rules are enforced; for business-rule validation we select only the needed keys as director via
    // a SECURITY DEFINER function. Instead, we'll use a helper function pattern.
    // Simplest: move settings read to a privileged query outside RLS by using pool directly.
    const { pool } = require('../db/connection');
    const settingsRes = await pool.query(`SELECT key, value FROM welfare_settings`);
    const settings = Object.fromEntries(settingsRes.rows.map(r => [r.key, r.value]));

    if (type === 'advance') {
      const maxAdv = parseFloat(settings.max_advance_kes || '3000');
      if (amt > maxAdv) {
        return res.redirect('/welfare/member?error=' + encodeURIComponent(`Exceeds maximum advance of KES 3,000`));
      }
      // Check outstanding advances
      const outstanding = await queryOne(
        `SELECT COUNT(*) AS cnt FROM welfare_applications
         WHERE member_id = $1 AND type = 'advance' AND status IN ('pending','approved')`,
        [memberId]
      );
      if (parseInt(outstanding.cnt, 10) >= parseInt(settings.max_advance_outstanding || '1', 10)) {
        return res.redirect('/welfare/member?error=' + encodeURIComponent('You already have an outstanding advance'));
      }
    }

    if (type === 'loan') {
      if (!settings.loan_interest_rate || settings.loan_interest_rate === null) {
        return res.redirect('/welfare/member?error=' + encodeURIComponent('Loan interest rate has not been set. A Director must configure it before loans can be approved.'));
      }
      // Max loan = 60% of contributions minus outstanding loan principal
      const maxPct = parseFloat(settings.loan_max_pct_contributions || '60') / 100;
      const totalContrib = await queryOne(
        `SELECT COALESCE(SUM(amount), 0) AS total FROM welfare_contributions WHERE member_id = $1`,
        [memberId]
      );
      const outstandingPrincipal = await queryOne(
        `SELECT COALESCE(SUM(wl.principal - COALESCE(rep.paid,0)), 0) AS outstanding
         FROM welfare_loans wl
         JOIN welfare_applications wa ON wa.id = wl.application_id
         LEFT JOIN (SELECT loan_id, SUM(amount) AS paid FROM welfare_repayments GROUP BY loan_id) rep ON rep.loan_id = wl.id
         WHERE wa.member_id = $1 AND wl.status = 'active'`,
        [memberId]
      );
      const maxLoan = parseFloat(totalContrib.total) * maxPct - parseFloat(outstandingPrincipal.outstanding);
      if (amt > maxLoan) {
        return res.redirect('/welfare/member?error=' + encodeURIComponent('Exceeds maximum loan'));
      }
    }

    const application = await queryOne(
      `INSERT INTO welfare_applications (member_id, type, amount, purpose)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [memberId, type, amt, purpose || null]
    );
    await logAudit(userId, 'INSERT', 'welfare_applications', application.id, null, { type, amount: amt, purpose });

    const chairs = await authQuery(
      `SELECT user_id FROM user_privileges WHERE privilege = 'welfare_chair' AND revoked_at IS NULL`
    );
    await notifyRoles(['director', 'head_teacher'], 'welfare',
      `New welfare ${type} application from ${req.session.user.full_name} requires approval.`, userId);
    await notifyUsers(chairs.rows.map(c => c.user_id), 'welfare',
      `New welfare ${type} application requires your approval.`);

    res.redirect('/welfare/member?success=' + encodeURIComponent(`Your ${type} application for KES ${amt.toLocaleString()} has been submitted.`));
  } catch (err) { next(err); }
});

// ============================================================
// POST /welfare/approvals/:id/approve
// ============================================================
router.post('/approvals/:id/approve', requireAuth, requireWelfareChairOrDirector, async (req, res, next) => {
  try {
    const appId = req.params.id;
    const userId = req.session.user.id;
    const user = req.session.user;

    const application = await queryOne(
      `SELECT wa.*, wm.user_id AS applicant_user_id
       FROM welfare_applications wa
       JOIN welfare_members wm ON wm.id = wa.member_id
       WHERE wa.id = $1`,
      [appId]
    );
    if (!application) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Application not found.', code: 404 });
    if (application.status !== 'pending') {
      return res.redirect('/welfare/approvals?error=' + encodeURIComponent('Application is no longer pending.'));
    }
    // Cannot approve own application
    if (application.applicant_user_id === userId) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You cannot approve your own application.', code: 403 });
    }

    // Determine capacity
    const isDirector = user.role === 'director';
    let capacity = isDirector ? 'director' : 'chair';

    // If applicant is director → head_teacher is second approver
    // The spec: if applicant is director, head_teacher is second approver (instead of director)
    // So for the director approver slot, head_teacher can fill it in this case
    const applicantIsDirector = application.applicant_user_id && await queryOne(
      `SELECT 1 FROM profiles WHERE id = $1 AND role = 'director'`,
      [application.applicant_user_id]
    );
    if (applicantIsDirector && user.role === 'head_teacher') {
      capacity = 'director'; // head_teacher stands in as second approver
    }

    // Check if already approved in this capacity
    const existing = await queryOne(
      `SELECT id FROM welfare_approvals WHERE application_id = $1 AND capacity = $2`,
      [appId, capacity]
    );
    if (existing) {
      return res.redirect('/welfare/approvals?error=' + encodeURIComponent(`You have already approved this application as ${capacity}.`));
    }

    await query(
      `INSERT INTO welfare_approvals (application_id, approved_by, capacity, decision)
       VALUES ($1, $2, $3, 'approve')`,
      [appId, userId, capacity]
    );

    // Check if both approvals are in
    const approvalCount = await queryOne(
      `SELECT COUNT(*) AS cnt FROM welfare_approvals WHERE application_id = $1 AND decision = 'approve'`,
      [appId]
    );
    if (parseInt(approvalCount.cnt, 10) >= 2) {
      await query(
        `UPDATE welfare_applications SET status = 'approved' WHERE id = $1`,
        [appId]
      );
      await createNotification(application.applicant_user_id, 'welfare',
        `Your welfare ${application.type} application for KES ${Number(application.amount).toLocaleString()} was approved.`);

      // For loans, create the loan record
      if (application.type === 'loan') {
        const { pool } = require('../db/connection');
        const settingsRes = await pool.query(`SELECT key, value FROM welfare_settings`);
        const settings = Object.fromEntries(settingsRes.rows.map(r => [r.key, r.value]));
        const rate = parseFloat(settings.loan_interest_rate || 0);
        const term = parseInt(settings.loan_term_months || 12, 10);
        const principal = parseFloat(application.amount);
        // Simple interest monthly instalment
        const monthlyRate = rate / 12;
        let instalment;
        if (monthlyRate === 0) {
          instalment = principal / term;
        } else {
          instalment = principal * monthlyRate * Math.pow(1 + monthlyRate, term) / (Math.pow(1 + monthlyRate, term) - 1);
        }
        await query(
          `INSERT INTO welfare_loans (application_id, principal, interest_rate, term_months, monthly_instalment, disbursed_at, status)
           VALUES ($1, $2, $3, $4, $5, NOW(), 'active')`,
          [appId, principal, rate, term, Math.round(instalment * 100) / 100]
        );
      }
    }

    await logAudit(userId, 'APPROVE', 'welfare_applications', appId, { status: 'pending' }, { capacity, decision: 'approve' });
    res.redirect('/welfare/approvals?success=' + encodeURIComponent('Application approved.'));
  } catch (err) { next(err); }
});

// ============================================================
// POST /welfare/approvals/:id/decline
// ============================================================
router.post('/approvals/:id/decline', requireAuth, requireWelfareChairOrDirector, async (req, res, next) => {
  try {
    const appId = req.params.id;
    const userId = req.session.user.id;
    const { reason } = req.body;

    if (!reason || !reason.trim()) {
      return res.redirect('/welfare/approvals?error=' + encodeURIComponent('A decline reason is required.'));
    }

    const application = await queryOne(
      `SELECT wa.*, wm.user_id AS applicant_user_id
       FROM welfare_applications wa
       JOIN welfare_members wm ON wm.id = wa.member_id
       WHERE wa.id = $1`,
      [appId]
    );
    if (!application) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Application not found.', code: 404 });
    if (application.status !== 'pending') {
      return res.redirect('/welfare/approvals?error=' + encodeURIComponent('Application is no longer pending.'));
    }
    if (application.applicant_user_id === userId) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You cannot decline your own application.', code: 403 });
    }

    const user = req.session.user;
    const isDirector = user.role === 'director';
    let capacity = isDirector ? 'director' : 'chair';

    const applicantIsDirector = application.applicant_user_id && await queryOne(
      `SELECT 1 FROM profiles WHERE id = $1 AND role = 'director'`,
      [application.applicant_user_id]
    );
    if (applicantIsDirector && user.role === 'head_teacher') {
      capacity = 'director';
    }

    await transaction(async (client) => {
      await client.query(
        `INSERT INTO welfare_approvals (application_id, approved_by, capacity, decision, reason)
         VALUES ($1, $2, $3, 'decline', $4)
         ON CONFLICT (application_id, capacity) DO UPDATE SET decision='decline', reason=$4, decided_at=NOW()`,
        [appId, userId, capacity, reason.trim()]
      );
      await client.query(
        `UPDATE welfare_applications SET status = 'declined', decline_reason = $1 WHERE id = $2`,
        [reason.trim(), appId]
      );
    });

    await logAudit(userId, 'DECLINE', 'welfare_applications', appId, { status: 'pending' }, { capacity, decision: 'decline', reason: reason.trim() });

    const appMember = await queryOne(
      `SELECT wm.user_id FROM welfare_applications wa JOIN welfare_members wm ON wm.id = wa.member_id WHERE wa.id = $1`,
      [appId]
    );
    if (appMember) {
      await createNotification(appMember.user_id, 'welfare', 'Welfare application declined');
    }

    res.redirect('/welfare/approvals?success=' + encodeURIComponent('Welfare application declined'));
  } catch (err) { next(err); }
});

// ============================================================
// POST /welfare/repay — Record a repayment
// ============================================================
router.post('/repay', requirePrivilege('record_welfare'), async (req, res, next) => {
  try {
    const { loan_id, amount, paid_at } = req.body;
    if (!loan_id || !amount || !paid_at) {
      return res.redirect((req.session.user.role === 'director' ? '/welfare' : '/welfare/record') + '?error=' + encodeURIComponent('loan_id, amount, and paid_at are required.'));
    }
    const amt = parseFloat(amount);
    if (isNaN(amt) || amt <= 0) {
      return res.redirect((req.session.user.role === 'director' ? '/welfare' : '/welfare/record') + '?error=' + encodeURIComponent('Amount must be a positive number.'));
    }
    const receiptNo = await nextReceiptNo();
    const userId = req.session.user.id;

    const repay = await queryOne(
      `INSERT INTO welfare_repayments (loan_id, amount, paid_at, recorded_by, receipt_no)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [loan_id, amt, paid_at, userId, receiptNo]
    );

    // Check if loan is now settled
    const totals = await queryOne(
      `SELECT wl.principal,
              COALESCE(SUM(wr.amount), 0) AS total_paid
       FROM welfare_loans wl
       LEFT JOIN welfare_repayments wr ON wr.loan_id = wl.id
       WHERE wl.id = $1
       GROUP BY wl.principal`,
      [loan_id]
    );
    if (totals && parseFloat(totals.total_paid) >= parseFloat(totals.principal)) {
      await query(`UPDATE welfare_loans SET status = 'settled' WHERE id = $1`, [loan_id]);
    }

    await logAudit(userId, 'INSERT', 'welfare_repayments', repay.id, null, { loan_id, amount: amt, paid_at, receipt_no: receiptNo });
    res.redirect((req.session.user.role === 'director' ? '/welfare' : '/welfare/record') + '?success=' + encodeURIComponent(`Repayment recorded. Receipt: ${receiptNo}`));
  } catch (err) { next(err); }
});

// ============================================================
// POST /welfare/enrol — Alias: form posts userId in body, we redirect to member-route
// ============================================================
router.post('/enrol', requireAuth, requireRole('director'), async (req, res, next) => {
  try {
    const targetUserId = (req.body.userId || '').trim();
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!targetUserId || !UUID_RE.test(targetUserId)) {
      return res.redirect((req.session.user.role === 'director' ? '/welfare' : '/welfare/record') + '?error=' + encodeURIComponent('Please select a valid staff member.'));
    }
    // Verify it belongs to an eligible staff member
    const eligible = await queryOne(
      `SELECT id FROM profiles WHERE id = $1 AND role IN ('teacher','senior_teacher','deputy','head_teacher','director','non_teaching_staff','secretary','accountant') AND status = 'active'`,
      [targetUserId]
    );
    if (!eligible) {
      return res.redirect((req.session.user.role === 'director' ? '/welfare' : '/welfare/record') + '?error=' + encodeURIComponent('Selected user is not an eligible staff member.'));
    }
    const enrolledBy = req.session.user.id;
    const member = await queryOne(
      `INSERT INTO welfare_members (user_id, enrolled_by)
       VALUES ($1, $2)
       ON CONFLICT (user_id) DO NOTHING
       RETURNING id`,
      [targetUserId, enrolledBy]
    );
    if (!member) {
      return res.redirect((req.session.user.role === 'director' ? '/welfare' : '/welfare/record') + '?error=' + encodeURIComponent('This staff member is already enrolled.'));
    }
    await logAudit(enrolledBy, 'INSERT', 'welfare_members', member.id, null, { user_id: targetUserId });
    res.redirect((req.session.user.role === 'director' ? '/welfare' : '/welfare/record') + '?success=' + encodeURIComponent('Staff member enrolled in welfare scheme.'));
  } catch (err) { next(err); }
});

// ============================================================
// POST /welfare/members/:userId/enrol — Enrol a member
// ============================================================
router.post('/members/:userId/enrol', requireAuth, requireRole('director'), async (req, res, next) => {
  try {
    const targetUserId = req.params.userId;
    const enrolledBy = req.session.user.id;

    const member = await queryOne(
      `INSERT INTO welfare_members (user_id, enrolled_by)
       VALUES ($1, $2)
       ON CONFLICT (user_id) DO NOTHING
       RETURNING id`,
      [targetUserId, enrolledBy]
    );
    if (!member) {
      return res.redirect((req.session.user.role === 'director' ? '/welfare' : '/welfare/record') + '?error=' + encodeURIComponent('This staff member is already enrolled.'));
    }
    await logAudit(enrolledBy, 'INSERT', 'welfare_members', member.id, null, { user_id: targetUserId });
    res.redirect((req.session.user.role === 'director' ? '/welfare' : '/welfare/record') + '?success=' + encodeURIComponent('Staff member enrolled in welfare scheme.'));
  } catch (err) { next(err); }
});

// ============================================================
// POST /welfare/members/:userId/privilege — Toggle privilege
// ============================================================
router.post('/members/:userId/privilege', requireAuth, requireRole('director'), async (req, res, next) => {
  try {
    const targetUserId = req.params.userId;
    const { privilege, action } = req.body; // action = 'grant' | 'revoke'
    const actorId = req.session.user.id;
    const requestedReturnTo = String(req.body.return_to || '');
    const returnTo = /^\/welfare(?:#privilege-member-[0-9a-f-]{36})?$/i.test(requestedReturnTo)
      ? requestedReturnTo
      : '/welfare#privileges';
    const redirectWithMessage = (kind, message) => {
      const [path, fragment] = returnTo.split('#');
      return res.redirect(`${path}?${kind}=${encodeURIComponent(message)}${fragment ? `#${fragment}` : ''}`);
    };

    if (!privilege || !['grant','revoke'].includes(action)) {
      return redirectWithMessage('error', 'Invalid privilege or action.');
    }

    const targetUser = await queryOne(`SELECT full_name FROM profiles WHERE id = $1`, [targetUserId]);
    const privLabel = privilege === 'welfare_chair' ? 'Welfare Chair' : privilege === 'record_welfare' ? 'Record Welfare' : privilege;

    if (action === 'grant') {
      const existing = await queryOne(
        `SELECT id FROM user_privileges WHERE user_id = $1 AND privilege = $2 AND revoked_at IS NULL`,
        [targetUserId, privilege]
      );
      if (existing) {
        return redirectWithMessage('error', 'This privilege is already active.');
      }
      const priv = await queryOne(
        `INSERT INTO user_privileges (user_id, privilege, granted_by) VALUES ($1, $2, $3) RETURNING id`,
        [targetUserId, privilege, actorId]
      );
      await logAudit(actorId, 'GRANT_PRIVILEGE', 'user_privileges', priv.id, null, { user_id: targetUserId, privilege });

      const msg = `${privLabel} privilege granted to ${targetUser?.full_name || 'user'}`;
      await createNotification(targetUserId, 'welfare', msg);

      return redirectWithMessage('success', msg);
    } else {
      const existing = await queryOne(
        `SELECT id FROM user_privileges WHERE user_id = $1 AND privilege = $2 AND revoked_at IS NULL`,
        [targetUserId, privilege]
      );
      if (!existing) {
        return redirectWithMessage('error', 'No active privilege found to revoke.');
      }
      await query(
        `UPDATE user_privileges SET revoked_at = NOW(), revoked_by = $1 WHERE id = $2`,
        [actorId, existing.id]
      );
      await logAudit(actorId, 'REVOKE_PRIVILEGE', 'user_privileges', existing.id, { privilege, active: true }, { revoked: true });

      const msg = `${privLabel} privilege revoked from ${targetUser?.full_name || 'user'}`;
      await createNotification(targetUserId, 'welfare', msg);

      return redirectWithMessage('success', msg);
    }
  } catch (err) { next(err); }
});

module.exports = router;
