const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll, transaction } = require('../db/connection');
const { 
  requireAuth, 
  requireRole,
  canViewFinance, 
  canManageFees, 
  logAudit, 
  paginate,
  validateRequired 
} = require('../middleware/auth');
const { getCurrentSchoolYear } = require('../lib/school-year');
const { generateReceiptPdf } = require('../lib/receipt-pdf');
const { generateMonthlyFinancePdf } = require('../lib/monthly-finance-report-pdf');
const { generateReceiptNumber } = require('../lib/receipt-number');
const { FEE_SECTIONS: RECORD_PAYMENT_FEE_SECTIONS, normalizeFeeSections } = require('../lib/fee-sections');
const { clearWizardProgress, guardWizardSubmission, hasWizardStep, recordWizardStep, wizardStepResponse } = require('../lib/wizard-progress');
const JSZip = require('jszip');
const PDFDocument = require('pdfkit');
const { isMpesaConfigured } = require('../lib/mpesa-daraja');
const {
  FeeScheduleValidationError,
  REQUIREMENT_CATEGORIES,
  calculateUniformTotal,
  calculateTotals,
  parseFeeScheduleInput
} = require('../lib/grade-fee-schedule');
const { createPdf: generateGradeFeePdf } = require('../lib/grade-fee-schedule-pdf');
const { getSchoolCrestFilePath, getSchoolIdentity } = require('../lib/school-identity');

function safeDownloadName(value) {
  const name = String(value || 'Learner').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return name || 'Learner';
}

function isValidDateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parsePaymentAllocations(body, selectedSections, totalAmount) {
  if (body.fee_allocation_version !== '1') return { allocations: null, error: null };
  const allocations = {};
  let allocatedCents = 0;
  for (const section of selectedSections) {
    const rawAmount = body[`allocation_${section}`];
    const amount = rawAmount == null || rawAmount === '' ? NaN : Number(rawAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return { allocations: null, error: `Enter the amount paid for ${section}.` };
    }
    const cents = Math.round(amount * 100);
    allocations[section] = cents / 100;
    allocatedCents += cents;
  }
  const paymentCents = Math.round(Number(totalAmount) * 100);
  if (allocatedCents !== paymentCents) {
    const allocated = (allocatedCents / 100).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const payment = (paymentCents / 100).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return { allocations: null, error: `Fee section amounts total KES ${allocated}; make the total amount KES ${payment}.` };
  }
  return { allocations, error: null };
}

function wantsJson(req) {
  return String(req.get('accept') || '').includes('application/json');
}

// ---------------------------------------------------------------------------
// GET /finance/my-statement - Learner's own or parent's linked learner statements.
// ---------------------------------------------------------------------------
router.get('/my-statement', requireAuth, requireRole('learner', 'parent'), async (req, res, next) => {
  try {
    const user = req.session.user;
    const currentYear = getCurrentSchoolYear();
    const params = [user.id];
    let links;
    if (user.role === 'learner') {
      links = `l.user_id=$1`;
    } else {
      links = `EXISTS (SELECT 1 FROM learner_guardians lg JOIN guardians g ON g.id=lg.guardian_id
                        WHERE lg.learner_id=l.id AND g.user_id=$1)`;
    }
    if (req.query.learner_id) {
      params.push(String(req.query.learner_id));
      links += ` AND l.id::text=$${params.length}`;
    }
    const learners = await queryAll(
      `SELECT l.id,l.full_name,l.admission_no,c.name AS class_name,
              COALESCE((SELECT SUM(fs.amount) FROM fee_structures fs WHERE fs.class_id=l.class_id AND fs.year=$${params.length + 1}),0) AS total_fee,
              COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.learner_id=l.id AND EXTRACT(YEAR FROM p.payment_date)=$${params.length + 1}),0) AS total_paid
       FROM learners l LEFT JOIN classes c ON c.id=l.class_id
       WHERE l.status='active' AND ${links} ORDER BY l.full_name`,
      [...params,currentYear]
    );
    if (req.query.learner_id && learners.length === 0) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can only view your own fee statement or one linked to your guardian account.', code: 403 });
    }
    const ids = learners.map(learner => learner.id);
    const payments = ids.length ? await queryAll(
      `SELECT p.learner_id,p.amount,p.method,p.reference,p.payment_date,r.receipt_no
       FROM payments p LEFT JOIN receipts r ON r.payment_id=p.id
       WHERE p.learner_id=ANY($1::uuid[]) ORDER BY p.created_at DESC, p.id DESC`, [ids]
    ) : [];
    const paymentsByLearner = Object.fromEntries(learners.map(learner => [learner.id, payments.filter(payment => payment.learner_id === learner.id)]));
    const parentPhone = user.role === 'parent'
      ? await queryOne(
        `SELECT COALESCE(NULLIF(g.phone, ''), p.phone, '') AS phone
         FROM profiles p LEFT JOIN guardians g ON g.user_id = p.id WHERE p.id = $1`,
        [user.id]
      )
      : null;
    const mpesaRequests = user.role === 'parent' && ids.length
      ? await query(
        `SELECT id, learner_id, amount, status, result_description, mpesa_receipt_number, created_at
         FROM mpesa_stk_requests
         WHERE parent_id = $1 AND learner_id = ANY($2::uuid[])
         ORDER BY created_at DESC`,
        [user.id, ids]
      ).then(result => result.rows)
      : [];
    const latestMpesaByLearner = Object.fromEntries(learners.map(learner => [
      learner.id,
      mpesaRequests.find(request => request.learner_id === learner.id) || null
    ]));
    const mpesaMessages = {
      sent: { type: 'success', text: 'M-Pesa prompt sent. Check the phone and enter your M-Pesa PIN to pay.' },
      pending: { type: 'error', text: 'An M-Pesa request is already awaiting confirmation for this learner.' },
      error: { type: 'error', text: 'Could not start the M-Pesa request. Check the number and try again.' },
      invalid: { type: 'error', text: 'Enter a valid phone number and a whole KES amount within the outstanding balance.' },
      setup: { type: 'error', text: 'M-Pesa sandbox is not ready. A public HTTPS callback URL must be configured.' }
    };
    res.render('finance/my-statement.njk', {
      title: user.role === 'parent' ? 'Children’s Fee Statements' : 'My Fee Statement',
      learners: learners.map(learner => {
        const balance = Math.max(0, Number(learner.total_fee) - Number(learner.total_paid));
        const mpesaRequest = latestMpesaByLearner[learner.id];
        return {
          ...learner,
          balance,
          maxPaymentAmount: Math.floor(balance),
          payments: paymentsByLearner[learner.id],
          mpesaRequest,
          mpesaCanPay: user.role === 'parent' && balance >= 1 && isMpesaConfigured()
            && !['initiating', 'pending', 'review'].includes(mpesaRequest?.status)
        };
      }),
      parentRole: user.role === 'parent',
      parentListMode: user.role === 'parent' && !req.query.learner_id,
      currentYear,
      parentPhone: parentPhone?.phone || '',
      mpesaNotice: mpesaMessages[req.query.mpesa] || null,
      mpesaConfigured: user.role === 'parent' && isMpesaConfigured()
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /finance - Overview (totals by class, term, outstanding balances)
// Roles: accountant, director, head_teacher, secretary, developer
// ---------------------------------------------------------------------------
router.get('/', requireAuth, canViewFinance, async (req, res, next) => {
  try {
    const currentYear = getCurrentSchoolYear();

    // 1. Total payments collected this year
    const totalPaymentsRes = await queryOne(
      `SELECT COALESCE(SUM(amount), 0) AS total_collected 
       FROM payments 
       WHERE EXTRACT(YEAR FROM payment_date) = $1`,
      [currentYear]
    );
    const totalCollected = parseFloat(totalPaymentsRes.total_collected || 0);
    const dailyCollectionRes = req.session.user.role === 'secretary'
      ? await queryOne(`SELECT COALESCE(SUM(amount),0) AS total, COUNT(*)::int AS count FROM payments WHERE payment_date = CURRENT_DATE`)
      : null;

    // 2. Total expected fees this year across all active learners
    // Calculated by multiplying active learners per class by that class's fee structures for the year
    const expectedRes = await queryAll(
      `SELECT fs.class_id, fs.term, fs.amount, COUNT(l.id) AS learner_count,
              (fs.amount * COUNT(l.id)) AS term_expected
       FROM fee_structures fs
       LEFT JOIN learners l ON l.class_id = fs.class_id AND l.status = 'active'
       WHERE fs.year = $1
       GROUP BY fs.class_id, fs.term, fs.amount`,
      [currentYear]
    );
    const totalExpected = expectedRes.reduce((sum, row) => sum + parseFloat(row.term_expected || 0), 0);
    const totalOutstanding = Math.max(0, totalExpected - totalCollected);

    // 3. Totals by class breakdown
    const classBreakdown = await queryAll(
      `SELECT c.id AS class_id, c.name AS class_name, c.grade,
              COUNT(DISTINCT l.id) AS learner_count,
              COALESCE(SUM(fs.amount), 0) AS fee_per_learner,
              COALESCE(SUM(fs.amount) * COUNT(DISTINCT l.id), 0) AS total_expected,
              COALESCE(p_agg.total_paid, 0) AS total_paid
       FROM classes c
       LEFT JOIN learners l ON l.class_id = c.id AND l.status = 'active'
       LEFT JOIN fee_structures fs ON fs.class_id = c.id AND fs.year = $1
       LEFT JOIN (
         SELECT l2.class_id, SUM(p.amount) AS total_paid
         FROM payments p
         JOIN learners l2 ON p.learner_id = l2.id
         WHERE EXTRACT(YEAR FROM p.payment_date) = $1
         GROUP BY l2.class_id
       ) p_agg ON p_agg.class_id = c.id
       GROUP BY c.id, c.name, c.grade, p_agg.total_paid
       ORDER BY c.grade ASC, c.name ASC`,
      [currentYear]
    );

    // 4. Recent payments (last 10)
    const recentPayments = await queryAll(
      `SELECT p.id, p.amount, p.method, p.reference, p.payment_date,
              l.full_name AS learner_name, l.admission_no, c.name AS class_name,
              r.receipt_no, u.full_name AS received_by_name
       FROM payments p
       JOIN learners l ON p.learner_id = l.id
       LEFT JOIN classes c ON l.class_id = c.id
       LEFT JOIN receipts r ON r.payment_id = p.id
       LEFT JOIN profiles u ON p.received_by = u.id
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT 10`
    );

    // 5. Fee structures for quick reference
    const structures = await queryAll(
      `SELECT fs.*, c.name AS class_name 
       FROM fee_structures fs
       LEFT JOIN classes c ON fs.class_id = c.id
       WHERE fs.year = $1
       ORDER BY fs.term ASC, c.grade ASC, c.name ASC`,
      [currentYear]
    );

    // All classes for fee structure modal/form
    const classes = await queryAll(`SELECT id, name, grade FROM classes ORDER BY grade ASC, name ASC`);

    res.render('finance/overview.njk', {
      title: 'Finance Overview',
      currentYear,
      totalCollected,
      dailyCollection: Number(dailyCollectionRes?.total || 0),
      dailyTransactionCount: Number(dailyCollectionRes?.count || 0),
      totalExpected,
      totalOutstanding,
      classBreakdown,
      recentPayments,
      structures,
      classes,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /finance/structure - Fee structures list
// Roles: canManageFees
// ---------------------------------------------------------------------------
router.get('/structure', requireAuth, canViewFinance, async (req, res, next) => {
  try {
    const year = parseInt(req.query.year) || getCurrentSchoolYear();
    const structures = await queryAll(
      `SELECT fs.*, c.name AS class_name, p.full_name AS set_by_name
       FROM fee_structures fs
       LEFT JOIN classes c ON fs.class_id = c.id
       LEFT JOIN profiles p ON fs.set_by = p.id
       WHERE fs.year = $1
       ORDER BY fs.term ASC, c.grade ASC, c.name ASC`,
      [year]
    );

    const classes = await queryAll(`SELECT id, name, grade FROM classes ORDER BY grade ASC, name ASC`);
    const gradeSchedules = await queryAll(
      `SELECT grade, year, version, updated_at
       FROM grade_fee_schedules
       ORDER BY year DESC, grade ASC`
    );

    res.render('finance/overview.njk', {
      title: 'Fee Structure',
      viewTab: 'structure',
      currentYear: year,
      structures,
      classes,
      gradeSchedules,
      canManageFeeSchedules: ['director', 'head_teacher'].includes(req.session.user.role),
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /finance/structure - Set fee structure for class/term/year
// Roles: canManageFees
// ---------------------------------------------------------------------------
router.post('/structure', requireAuth, canManageFees, async (req, res, next) => {
  try {
    const { class_id, term, year, amount, description } = req.body;
    const errors = validateRequired(['term', 'year', 'amount'], req.body);
    if (errors.length > 0) {
      return res.redirect(`/finance?error=${encodeURIComponent(errors[0])}`);
    }

    const termNum = parseInt(term, 10);
    const yearNum = parseInt(year, 10);
    const amountNum = parseFloat(amount);
    const classIdVal = class_id && class_id.trim() ? class_id.trim() : null;

    if (termNum < 1 || termNum > 3) {
      return res.redirect('/finance?error=Term+must+be+between+1+and+3');
    }
    if (isNaN(amountNum) || amountNum < 0) {
      return res.redirect('/finance?error=Amount+must+be+a+positive+number');
    }

    // Upsert fee structure
    const existing = await queryOne(
      `SELECT id, amount, description FROM fee_structures 
       WHERE (class_id = $1 OR (class_id IS NULL AND $1 IS NULL)) AND term = $2 AND year = $3`,
      [classIdVal, termNum, yearNum]
    );

    let resultId;
    if (existing) {
      await query(
        `UPDATE fee_structures 
         SET amount = $1, description = $2, set_by = $3, updated_at = NOW()
         WHERE id = $4`,
        [amountNum, description || null, req.session.user.id, existing.id]
      );
      resultId = existing.id;
      await logAudit(
        req.session.user.id,
        'UPDATE_FEE_STRUCTURE',
        'fee_structures',
        resultId,
        existing,
        { amount: amountNum, description, term: termNum, year: yearNum, class_id: classIdVal }
      );
    } else {
      const inserted = await queryOne(
        `INSERT INTO fee_structures (class_id, term, year, amount, description, set_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [classIdVal, termNum, yearNum, amountNum, description || null, req.session.user.id]
      );
      resultId = inserted.id;
      await logAudit(
        req.session.user.id,
        'CREATE_FEE_STRUCTURE',
        'fee_structures',
        resultId,
        null,
        { amount: amountNum, description, term: termNum, year: yearNum, class_id: classIdVal }
      );
    }

    res.redirect('/finance?success=Fee+structure+saved+successfully');
  } catch (err) {
    next(err);
  }
});

router.get('/grade-schedule/:grade/:year/pdf', requireAuth, canViewFinance, async (req, res, next) => {
  try {
    const grade = Number(req.params.grade);
    const year = Number(req.params.year);
    if (!Number.isInteger(grade) || grade < 1 || grade > 9 || !Number.isInteger(year) || year < 2000 || year > 2100) {
      return res.status(404).render('error.njk', {
        title: 'Fee structure not found',
        message: 'The requested fee structure could not be found.',
        code: 404
      });
    }

    const schedule = await queryOne(
      `SELECT s.*, p.full_name AS updated_by_name
       FROM grade_fee_schedules s
       LEFT JOIN profiles p ON p.id = s.updated_by
       WHERE s.grade = $1 AND s.year = $2`,
      [grade, year]
    );
    if (!schedule) {
      return res.status(404).render('error.njk', {
        title: 'Fee structure not found',
        message: 'The requested fee structure could not be found.',
        code: 404
      });
    }

    const pdf = await generateGradeFeePdf(schedule);
    res.type('application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Grade_${grade}_Fee_Structure_${year}_v${schedule.version}.pdf"`
    );
    res.send(pdf);
  } catch (err) {
    next(err);
  }
});

router.get('/grade-schedule/:grade/:year', requireAuth, canViewFinance, async (req, res, next) => {
  try {
    const grade = Number(req.params.grade);
    const year = Number(req.params.year);
    if (!Number.isInteger(grade) || grade < 1 || grade > 9 || !Number.isInteger(year) || year < 2000 || year > 2100) {
      return res.status(404).render('error.njk', {
        title: 'Fee structure not found',
        message: 'The requested fee structure could not be found.',
        code: 404
      });
    }

    const schedule = await queryOne(
      `SELECT s.*, p.full_name AS updated_by_name
       FROM grade_fee_schedules s
       LEFT JOIN profiles p ON p.id = s.updated_by
       WHERE s.grade = $1 AND s.year = $2`,
      [grade, year]
    );
    if (!schedule) {
      return res.status(404).render('error.njk', {
        title: 'Fee structure not found',
        message: 'The requested fee structure could not be found.',
        code: 404
      });
    }

    res.render('finance/grade-schedule.njk', {
      title: `Grade ${grade} Fee Structure ${year}`,
      schedule,
      totals: calculateTotals(schedule.fee_items),
      uniformTotal: calculateUniformTotal(schedule.uniform_items),
      requirementCategories: REQUIREMENT_CATEGORIES,
      canEditSchedule: ['director', 'head_teacher'].includes(req.session.user.role),
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

router.post('/grade-schedule/:grade/:year', requireAuth, canManageFees, async (req, res, next) => {
  try {
    const grade = Number(req.params.grade);
    const year = Number(req.params.year);
    if (!Number.isInteger(grade) || grade < 1 || grade > 9 || !Number.isInteger(year) || year < 2000 || year > 2100) {
      return res.status(404).render('error.njk', {
        title: 'Fee structure not found',
        message: 'The requested fee structure could not be found.',
        code: 404
      });
    }

    let updatedSchedule;
    try {
      updatedSchedule = parseFeeScheduleInput(req.body);
    } catch (error) {
      if (!(error instanceof FeeScheduleValidationError)) throw error;
      return res.redirect(
        `/finance/grade-schedule/${grade}/${year}?error=${encodeURIComponent(error.message)}`
      );
    }

    await transaction(async client => {
      const current = await client.query(
        `SELECT * FROM grade_fee_schedules WHERE grade = $1 AND year = $2 FOR UPDATE`,
        [grade, year]
      );
      if (!current.rows[0]) {
        const error = new Error('The requested fee structure could not be found.');
        error.status = 404;
        throw error;
      }

      const before = current.rows[0];
      const result = await client.query(
        `UPDATE grade_fee_schedules
         SET fee_items = $1::jsonb,
             uniform_items = $2::jsonb,
             new_learner_fees = $3::jsonb,
             optional_items = $4::jsonb,
             payment_methods = $5::jsonb,
             payment_note = $6,
             payment_phone = $7,
             requirements = $8::jsonb,
             version = version + 1,
             updated_by = $9,
             updated_at = NOW()
         WHERE grade = $10 AND year = $11
         RETURNING *`,
        [
          JSON.stringify(updatedSchedule.feeItems),
          JSON.stringify(updatedSchedule.uniformItems),
          JSON.stringify(updatedSchedule.newLearnerFees),
          JSON.stringify(updatedSchedule.optionalItems),
          JSON.stringify(updatedSchedule.paymentMethods),
          updatedSchedule.paymentNote,
          updatedSchedule.paymentPhone,
          JSON.stringify(updatedSchedule.requirements),
          req.session.user.id,
          grade,
          year
        ]
      );

      await client.query(
        `INSERT INTO audit_log (actor_id, action, table_name, record_id, before_data, after_data)
         VALUES ($1, 'UPDATE_GRADE_FEE_SCHEDULE', 'grade_fee_schedules', NULL, $2, $3)`,
        [
          req.session.user.id,
          JSON.stringify(before),
          JSON.stringify(result.rows[0])
        ]
      );
    });

    res.redirect(`/finance/grade-schedule/${grade}/${year}?success=Fee+structure+and+requirements+saved`);
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /finance/payments - Payments list (searchable, paginated)
// ---------------------------------------------------------------------------
router.get('/payments', requireAuth, canViewFinance, async (req, res, next) => {
  try {
    const { page, limit, offset } = paginate(req);
    const search = (req.query.q || req.query.search || '').trim();
    const method = (req.query.method || '').trim();
    const classId = (req.query.class_id || '').trim();

    let whereConditions = [];
    let params = [];
    if (req.session.user.role === 'parent') {
      params.push(req.session.user.id);
      whereConditions.push(`EXISTS (SELECT 1 FROM learner_guardians lg JOIN guardians g ON g.id=lg.guardian_id WHERE g.user_id=$${params.length} AND lg.learner_id=p.learner_id)`);
    }
    if (req.query.learner_id) {
      const learnerId = String(req.query.learner_id);
      if (req.session.user.role === 'parent') {
        const linked = await queryOne(`SELECT 1 FROM learner_guardians lg JOIN guardians g ON g.id=lg.guardian_id WHERE g.user_id=$1 AND lg.learner_id=$2 LIMIT 1`, [req.session.user.id, learnerId]);
        if (!linked) return res.status(403).render('error.njk', { title: 'Access Denied', message: 'This learner is not linked to your account.', code: 403 });
      }
      params.push(learnerId);
      whereConditions.push(`p.learner_id=$${params.length}`);
    }
    if (req.query.day === 'today') whereConditions.push(`p.payment_date = (now() AT TIME ZONE 'Africa/Nairobi')::date`);

    if (search) {
      params.push(`%${search}%`);
      whereConditions.push(`(l.full_name ILIKE $${params.length} OR l.admission_no ILIKE $${params.length} OR r.receipt_no ILIKE $${params.length} OR p.reference ILIKE $${params.length})`);
    }

    if (method) {
      params.push(method);
      whereConditions.push(`p.method = $${params.length}`);
    }

    if (classId) {
      params.push(classId);
      whereConditions.push(`l.class_id = $${params.length}`);
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

    // Count
    const countRes = await queryOne(
      `SELECT COUNT(p.id) AS total
       FROM payments p
       JOIN learners l ON p.learner_id = l.id
       LEFT JOIN receipts r ON r.payment_id = p.id
       ${whereClause}`,
      params
    );
    const totalItems = parseInt(countRes.total, 10);
    const totalPages = Math.ceil(totalItems / limit);

    // List
    const dataParams = [...params, limit, offset];
    const payments = await queryAll(
      `SELECT p.id, p.amount, p.method, p.reference, p.payment_date, p.created_at,
              l.id AS learner_id, l.full_name AS learner_name, l.admission_no,
              c.name AS class_name, r.receipt_no, u.full_name AS received_by_name
       FROM payments p
       JOIN learners l ON p.learner_id = l.id
       LEFT JOIN classes c ON l.class_id = c.id
       LEFT JOIN receipts r ON r.payment_id = p.id
       LEFT JOIN profiles u ON p.received_by = u.id
       ${whereClause}
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams
    );

    const classes = await queryAll(`SELECT id, name FROM classes ORDER BY grade ASC, name ASC`);

    res.render('finance/overview.njk', {
      title: 'Payments List',
      viewTab: 'payments',
      payments,
      page,
      totalPages,
      totalItems,
      baseUrl: '/finance/payments',
      search,
      selectedMethod: method,
      selectedClass: classId,
      selectedDay: req.query.day || '',
      classes,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

router.get('/payments/receipts.zip', requireAuth, requireRole('director', 'accountant', 'developer'), async (req, res, next) => {
  try {
    const date = String(req.query.date || '');
    if (!isValidDateOnly(date)) {
      return res.status(400).render('error.njk', { title: 'Choose a date', message: 'Choose a valid payment date for the receipt archive.', code: 400 });
    }
    const receipts = await queryAll(
      `SELECT r.receipt_no, l.full_name AS learner_name FROM receipts r JOIN payments p ON p.id=r.payment_id JOIN learners l ON l.id=p.learner_id
       WHERE p.payment_date=$1 ORDER BY l.full_name, r.receipt_no`, [date]
    );
    if (!receipts.length) return res.redirect(`/finance/payments?error=No+receipts+were+issued+on+that+date`);
    const archive = new JSZip();
    for (const row of receipts) {
      const details = await loadReceiptDetails(row.receipt_no, req.session.user);
      if (details) archive.file(`${safeDownloadName(details.receipt.learner_name)}-${String(row.receipt_no).replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`, await generateReceiptPdf(details.receipt, details));
    }
    const buffer = await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    res.set({ 'Content-Type': 'application/zip', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    res.attachment(`fee-receipts-${date}.zip`).send(buffer);
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------------------
// GET /finance/payments/record - Form to record payment
// Roles: secretary, accountant, developer, head_teacher, director
// ---------------------------------------------------------------------------
async function renderRecordPaymentForm(res, { formData = {}, error = null } = {}) {
  const learners = await queryAll(
    `SELECT l.id, l.admission_no, l.full_name, c.name AS class_name
     FROM learners l
     LEFT JOIN classes c ON c.id = l.class_id
     WHERE l.status = 'active'
     ORDER BY l.admission_no ASC`
  );
  const learnerId = String(formData.learner_id || '');
  const selectedFeeSections = normalizeFeeSections(formData.fee_sections || formData.fee_section, { defaultToTuition: true }) || ['tuition'];

  return res.render('finance/record-payment.njk', {
    title: 'Record Fee Payment',
    learners,
    selectedLearner: learners.find((learner) => learner.id === learnerId) || null,
    feeSections: RECORD_PAYMENT_FEE_SECTIONS,
    selectedFeeSections,
    formData,
    today: new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Nairobi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date()),
    flash_error: error
  });
}

function respondWithPaymentValidationError(req, res, { formData = req.body, error }) {
  if (wantsJson(req)) return res.status(422).json({ ok: false, message: error });
  return renderRecordPaymentForm(res, { formData, error });
}

router.get('/payments/record', requireAuth, canViewFinance, async (req, res, next) => {
  try {
    const formData = { learner_id: req.query.learner_id || '', learner_search: '' };
    return await renderRecordPaymentForm(res, { formData, error: req.query.error || null });
  } catch (err) {
    next(err);
  }
});

router.post('/payments/record/validate-step', requireAuth, canViewFinance, async (req, res, next) => {
  try {
    const step = String(req.body._wizard_step || '');
    if (step === '1') {
      const learnerId = String(req.body.learner_id || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(learnerId)) return res.status(400).json({ ok: false, message: 'Choose a learner from the matching suggestions.' });
      const learner = await queryOne(`SELECT id FROM learners WHERE id=$1 AND status='active'`, [learnerId]);
      return learner ? wizardStepResponse(req, res, 'fee-payment', 1, 3) : res.status(400).json({ ok: false, message: 'Choose an active learner.' });
    }
    if (step === '2') {
      const learnerId = String(req.body.learner_id || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(learnerId)) return res.status(400).json({ ok: false, message: 'Choose an active learner before entering payment details.' });
      const learner = await queryOne(`SELECT id FROM learners WHERE id=$1 AND status='active'`, [learnerId]);
      if (!learner) return res.status(400).json({ ok: false, message: 'Choose an active learner before entering payment details.' });
      if (!hasWizardStep(req, 'fee-payment', 1) && !recordWizardStep(req, 'fee-payment', 1, 3)) return res.status(400).json({ ok: false, message: 'Choose an active learner before entering payment details.' });
      const amount = Number(req.body.amount);
      const date = new Date(`${req.body.payment_date || ''}T00:00:00Z`);
      const sections = normalizeFeeSections(req.body.fee_sections || req.body.fee_section);
      if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ ok: false, message: 'Enter a payment amount greater than zero.' });
      if (!['cash', 'mpesa', 'bank', 'cheque', 'other'].includes(req.body.method)) return res.status(400).json({ ok: false, message: 'Choose a valid payment method.' });
      if (!sections) return res.status(400).json({ ok: false, message: 'Choose at least one valid fee section.' });
      if (!isValidDateOnly(String(req.body.payment_date || '')) || Number.isNaN(date.getTime())) return res.status(400).json({ ok: false, message: 'Choose a valid payment date.' });
      const allocation = parsePaymentAllocations(req.body, sections, amount);
      if (allocation.error) return res.status(400).json({ ok: false, message: allocation.error });
      return wizardStepResponse(req, res, 'fee-payment', 2, 3);
    }
    if (step === '3') {
      const learnerId = String(req.body.learner_id || '');
      const amount = Number(req.body.amount);
      const date = new Date(`${req.body.payment_date || ''}T00:00:00Z`);
      const learner = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(learnerId)
        ? await queryOne(`SELECT id FROM learners WHERE id=$1 AND status='active'`, [learnerId])
        : null;
      const sections = normalizeFeeSections(req.body.fee_sections || req.body.fee_section);
      const allocation = sections ? parsePaymentAllocations(req.body, sections, amount) : { error: null };
      if (!learner || !Number.isFinite(amount) || amount <= 0 || !['cash', 'mpesa', 'bank', 'cheque', 'other'].includes(req.body.method)
          || !sections || !isValidDateOnly(String(req.body.payment_date || '')) || Number.isNaN(date.getTime()) || allocation.error) {
        return res.status(400).json({ ok: false, message: 'Review the learner and payment details before confirming the receipt.' });
      }
      if (!hasWizardStep(req, 'fee-payment', 2)) return res.status(400).json({ ok: false, message: 'Complete the payment details before reviewing the receipt.' });
      return wizardStepResponse(req, res, 'fee-payment', 3, 3);
    }
    return res.status(400).json({ ok: false, message: 'This payment step is invalid.' });
  } catch (error) { return next(error); }
});

// ---------------------------------------------------------------------------
// POST /finance/payments/record - Record payment
// Sequential receipt number (e.g. REC-2027-0001)
// ---------------------------------------------------------------------------
router.post('/payments/record', requireAuth, canViewFinance, async (req, res, next) => {
  try {
    const wizardInstance = typeof req.body._wizard_instance === 'string'
      ? req.body._wizard_instance.trim().slice(0, 80)
      : '';
    if (wizardInstance && req.session._paymentReceipts?.[wizardInstance]) {
      const previousReceipt = req.session._paymentReceipts[wizardInstance];
      const receiptUrl = `/finance/receipts/${encodeURIComponent(previousReceipt)}`;
      if (wantsJson(req)) return res.json({ ok: true, receiptNo: previousReceipt, receiptUrl, downloadUrl: `${receiptUrl}/pdf` });
      return res.redirect(`${receiptUrl}?payment=confirmed`);
    }
    const blocked = guardWizardSubmission(req, res, 'fee-payment', 3, 'Complete each payment step before confirming the receipt.');
    if (blocked) return blocked;
    const { learner_id, amount, method, payment_date, reference } = req.body;
    const errors = validateRequired(['learner_id', 'amount', 'method', 'payment_date'], req.body);
    if (errors.length > 0) {
      return await respondWithPaymentValidationError(req, res, { error: errors.join(' ') });
    }

    const learnerId = typeof learner_id === 'string' ? learner_id : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(learnerId)) {
      return await respondWithPaymentValidationError(req, res, {
        formData: { ...req.body, learner_id: '' },
        error: 'Select an active learner from the search suggestions.'
      });
    }
    const activeLearner = await queryOne(
      `SELECT id FROM learners WHERE id = $1 AND status = 'active'`,
      [learnerId]
    );
    if (!activeLearner) {
      return await respondWithPaymentValidationError(req, res, {
        formData: { ...req.body, learner_id: '' },
        error: 'Select an active learner from the search suggestions.'
      });
    }

    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      return await respondWithPaymentValidationError(req, res, {
        formData: req.body,
        error: 'Payment amount must be greater than zero.'
      });
    }

    // Older callers post no section; tuition is the safe default.
    const selectedSections = normalizeFeeSections(req.body.fee_sections || req.body.fee_section, { defaultToTuition: true });
    if (!selectedSections) {
      return await respondWithPaymentValidationError(req, res, {
        formData: req.body,
        error: `Choose one or more fee sections: ${RECORD_PAYMENT_FEE_SECTIONS.join(', ')}`
      });
    }
    const section = selectedSections.map((value) => value[0].toUpperCase() + value.slice(1)).join(', ');

    const validMethods = ['cash', 'mpesa', 'bank', 'cheque', 'other'];
    if (!validMethods.includes(method)) {
      return await respondWithPaymentValidationError(req, res, {
        formData: req.body,
        error: `Method must be one of: ${validMethods.join(', ')}`
      });
    }

    if (!isValidDateOnly(String(payment_date))) {
      return await respondWithPaymentValidationError(req, res, {
        formData: req.body,
        error: 'Choose a valid payment date.'
      });
    }
    const allocationResult = parsePaymentAllocations(req.body, selectedSections, parsedAmount);
    if (allocationResult.error) {
      return await respondWithPaymentValidationError(req, res, {
        formData: req.body,
        error: allocationResult.error
      });
    }

    const payYear = new Date(payment_date).getFullYear() || new Date().getFullYear();
    const receiptResult = await transaction(async (client) => {
      // 1. Insert payment
      const pRes = await client.query(
        `INSERT INTO payments (learner_id, amount, method, reference, payment_date, received_by, fee_section, fee_allocations)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         RETURNING id`,
        [learnerId, parsedAmount, method, reference ? reference.trim() : null, payment_date, req.session.user.id, section, JSON.stringify(allocationResult.allocations || {})]
      );
      const paymentId = pRes.rows[0].id;

      // 2. Generate sequential receipt number
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['mrs.receipt-number']);
      const receiptNo = await generateReceiptNumber(client, payYear);

      // 3. Insert receipt
      await client.query(
        `INSERT INTO receipts (receipt_no, payment_id, issued_by)
         VALUES ($1, $2, $3)`,
        [receiptNo, paymentId, req.session.user.id]
      );

      // 4. Audit
      await client.query(
        `INSERT INTO audit_log (actor_id, action, table_name, record_id, before_data, after_data)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          req.session.user.id,
          'RECORD_PAYMENT',
          'payments',
          paymentId,
          null,
          JSON.stringify({ learner_id: learnerId, amount: parsedAmount, method, reference, receiptNo, payment_date, wizard_instance: wizardInstance || null })
        ]
      );

      return receiptNo;
    });

    const receiptUrl = `/finance/receipts/${encodeURIComponent(receiptResult)}`;
    if (wizardInstance) {
      req.session._paymentReceipts ||= {};
      req.session._paymentReceipts[wizardInstance] = receiptResult;
      const completed = Object.keys(req.session._paymentReceipts);
      for (const stale of completed.slice(0, Math.max(0, completed.length - 20))) delete req.session._paymentReceipts[stale];
    }
    clearWizardProgress(req, 'fee-payment');
    if (wantsJson(req)) {
      return res.json({ ok: true, receiptNo: receiptResult, receiptUrl, downloadUrl: `${receiptUrl}/pdf` });
    }
    return res.redirect(`${receiptUrl}?payment=confirmed`);
  } catch (err) {
    next(err);
  }
});

async function requireReceiptAccess(req, res, next) {
  const user = req.session.user;
  if (['parent', 'learner'].includes(user.role)) {
    try {
      const owned = await queryOne(
        `SELECT 1
         FROM receipts r
         JOIN payments p ON p.id = r.payment_id
         LEFT JOIN learner_guardians lg ON lg.learner_id = p.learner_id
         LEFT JOIN guardians g ON g.id = lg.guardian_id
         WHERE r.receipt_no = $1
           AND (($2 = 'parent' AND g.user_id = $3)
             OR ($2 = 'learner' AND p.learner_id = $3))
         LIMIT 1`,
        [req.params.receiptNo, user.role, user.id]
      );
      if (!owned) return res.status(404).render('error.njk', { title: 'Receipt Not Found', message: 'This receipt is not available to your account.', code: 404 });
      return next();
    } catch (error) { return next(error); }
  }
  return canViewFinance(req, res, next);
}

async function loadReceiptDetails(receiptNo, user) {
  const receipt = await queryOne(
      `SELECT r.receipt_no, r.created_at AS receipt_date,
              p.id AS payment_id, p.amount, p.method, p.reference, p.payment_date, p.created_at AS recorded_at,
              p.fee_section, p.fee_allocations,
              l.id AS learner_id, l.full_name AS learner_name, l.admission_no,
              c.id AS class_id, c.name AS class_name,
              u.full_name AS received_by_name, guardian.full_name AS payer_name
       FROM receipts r
       JOIN payments p ON r.payment_id = p.id
       JOIN learners l ON p.learner_id = l.id
       LEFT JOIN classes c ON l.class_id = c.id
       LEFT JOIN profiles u ON p.received_by = u.id
       LEFT JOIN LATERAL (
         SELECT g.full_name FROM learner_guardians lg JOIN guardians g ON g.id=lg.guardian_id
         WHERE lg.learner_id=l.id ORDER BY lg.is_primary DESC LIMIT 1
       ) guardian ON TRUE
       WHERE r.receipt_no = $1`,
      [receiptNo]
    );

  if (!receipt) return null;

  if (user.role === 'parent') {
    const linkedLearner = await queryOne(
      `SELECT 1 FROM learner_guardians lg
       JOIN guardians g ON g.id = lg.guardian_id
       WHERE g.user_id = $1 AND lg.learner_id = $2
       LIMIT 1`,
      [user.id, receipt.learner_id]
    );
    if (!linkedLearner) return null;
  }

  if (user.role === 'learner') {
    const ownsLearner = await queryOne('SELECT 1 FROM learners WHERE id = $1 AND user_id = $2 LIMIT 1', [receipt.learner_id, user.id]);
    if (!ownsLearner) return null;
  }

  const payYear = new Date(receipt.payment_date).getFullYear();
  const termRow = await queryOne(
    `SELECT term, starts_on, ends_on, school_year AS year
     FROM school_academic_terms
     WHERE $1::date BETWEEN starts_on AND ends_on
     ORDER BY school_year DESC LIMIT 1`, [receipt.payment_date]
  );
  const fallbackStructure = !termRow ? await queryOne(
    `SELECT term, year FROM fee_structures WHERE class_id = $1 AND year = $2 ORDER BY term LIMIT 1`,
    [receipt.class_id, payYear]
  ) : null;
  const term = Number(termRow?.term || fallbackStructure?.term || 1);
  const invoiceYear = Number(termRow?.year || fallbackStructure?.year || payYear);
  const [scheduledFeeItems, paidRes] = await Promise.all([
    queryAll(
      `SELECT item->>'label' AS description,
              COALESCE(NULLIF(item->>'condition', ''), 'School fees') AS category,
              COALESCE(NULLIF(item->>($3), '')::numeric, 0) AS amount
       FROM grade_fee_schedules s
       CROSS JOIN LATERAL jsonb_array_elements(s.fee_items) AS item
       WHERE s.grade = (SELECT c.grade FROM classes c WHERE c.id = $1)
         AND s.year = $2
         AND COALESCE(NULLIF(item->>($3), '')::numeric, 0) > 0
       ORDER BY item->>'label'`, [receipt.class_id, invoiceYear, `term${term}`]
    ),
    termRow ? queryOne(
      `SELECT COALESCE(SUM(amount), 0) AS total_paid FROM payments
       WHERE learner_id = $1 AND payment_date BETWEEN $2::date AND $3::date`,
      [receipt.learner_id, termRow.starts_on, termRow.ends_on]
    ) : queryOne(
      `SELECT COALESCE(SUM(amount), 0) AS total_paid FROM payments
       WHERE learner_id = $1 AND EXTRACT(YEAR FROM payment_date) = $2`,
      [receipt.learner_id, invoiceYear]
    )
  ]);
  let feeItems = scheduledFeeItems;
  if (!feeItems.length) {
    const structure = await queryOne(
      `SELECT description, amount FROM fee_structures WHERE class_id = $1 AND term = $2 AND year = $3`,
      [receipt.class_id, term, invoiceYear]
    );
    if (structure) feeItems = [{ description: structure.description || 'School fees', category: 'School fees', amount: structure.amount }];
  }
  const totalFee = feeItems.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const totalPaid = Number(paidRes?.total_paid || 0);
  const feeAllocations = receipt.fee_allocations && typeof receipt.fee_allocations === 'object' && !Array.isArray(receipt.fee_allocations)
    ? receipt.fee_allocations : {};
  const paymentAllocationItems = Object.entries(feeAllocations)
    .filter(([, amount]) => Number.isFinite(Number(amount)) && Number(amount) > 0)
    .map(([section, amount]) => ({ section: section[0].toUpperCase() + section.slice(1), amount: Number(amount) }));
  const paymentAllocationRecorded = paymentAllocationItems.length > 0;
  if (!paymentAllocationRecorded) {
    paymentAllocationItems.push({ section: receipt.fee_section || 'School fees', amount: Number(receipt.amount), recordedSplit: false });
  }
  return {
    receipt,
    payYear,
    term,
    invoiceYear,
    feeItems,
    totalFee,
    totalPaid,
    paymentAllocationItems,
    paymentAllocationRecorded,
    balanceRemaining: totalFee - totalPaid,
    generatedAt: new Date()
  };
}

// ---------------------------------------------------------------------------
// GET /finance/receipts/:receiptNo/pdf - Download a PDF receipt
// ---------------------------------------------------------------------------
router.get('/receipts/:receiptNo/pdf', requireAuth, requireReceiptAccess, async (req, res, next) => {
  try {
    const details = await loadReceiptDetails(req.params.receiptNo, req.session.user);
    if (!details) {
      return res.status(404).render('error.njk', {
        title: 'Receipt Not Found',
        message: 'This receipt does not exist or is not available to your account.',
        code: 404
      });
    }

    const pdf = await generateReceiptPdf(details.receipt, details);
    const filename = safeDownloadName(details.receipt.learner_name);
    res.set({
      'Content-Type': 'application/pdf',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': String(pdf.length)
    });
    res.attachment(`${filename}.pdf`).send(pdf);
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /finance/receipts/:receiptNo - View and print a receipt
// ---------------------------------------------------------------------------
router.get('/receipts/:receiptNo', requireAuth, requireReceiptAccess, async (req, res, next) => {
  try {
    const details = await loadReceiptDetails(req.params.receiptNo, req.session.user);
    if (!details) {
      return res.status(404).render('error.njk', {
        title: 'Receipt Not Found',
        message: 'This receipt does not exist or is not available to your account.',
        code: 404
      });
    }

    res.render('finance/receipt.njk', {
      title: `Receipt ${details.receipt.receipt_no}`,
      paymentConfirmed: req.query.payment === 'confirmed',
      ...details
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /finance/balances - Outstanding balances per learner (paginated, sortable)
// ---------------------------------------------------------------------------
router.get('/balances', requireAuth, canViewFinance, async (req, res, next) => {
  try {
    const { page, limit, offset } = paginate(req);
    const search = (req.query.q || req.query.search || '').trim();
    const classId = (req.query.class_id || '').trim();
    const sort = req.query.sort || 'balance_desc';
    const currentYear = getCurrentSchoolYear();

    let sortClause = 'ORDER BY balance DESC, l.admission_no ASC';
    if (sort === 'balance_asc') sortClause = 'ORDER BY balance ASC, l.admission_no ASC';
    if (sort === 'name_asc') sortClause = 'ORDER BY l.full_name ASC';
    if (sort === 'adm_asc') sortClause = 'ORDER BY l.admission_no ASC';
    if (sort === 'class_asc') sortClause = 'ORDER BY c.name ASC, l.admission_no ASC';

    // Count learners matching filter
    let countWhere = [`l.status = 'active'`];
    let countParams = [];

    if (search) {
      countParams.push(`%${search}%`);
      countWhere.push(`(l.full_name ILIKE $${countParams.length} OR l.admission_no ILIKE $${countParams.length})`);
    }

    if (classId) {
      countParams.push(classId);
      countWhere.push(`l.class_id = $${countParams.length}`);
    }

    const countRes = await queryOne(
      `SELECT COUNT(l.id) AS total FROM learners l WHERE ${countWhere.join(' AND ')}`,
      countParams
    );
    const totalItems = parseInt(countRes ? countRes.total : 0, 10);
    const totalPages = Math.ceil(totalItems / limit);

    // Query balances
    let dataWhere = [`l.status = 'active'`];
    let dataParams = [currentYear];

    if (search) {
      dataParams.push(`%${search}%`);
      dataWhere.push(`(l.full_name ILIKE $${dataParams.length} OR l.admission_no ILIKE $${dataParams.length})`);
    }

    if (classId) {
      dataParams.push(classId);
      dataWhere.push(`l.class_id = $${dataParams.length}`);
    }

    const allParams = [...dataParams, limit, offset];
    const learners = await queryAll(
      `SELECT l.id, l.admission_no, l.full_name, c.name AS class_name,
              COALESCE(fs_sum.total_fee, 0) AS total_fee,
              COALESCE(p_sum.total_paid, 0) AS total_paid,
              GREATEST(0, COALESCE(fs_sum.total_fee, 0) - COALESCE(p_sum.total_paid, 0)) AS balance
       FROM learners l
       LEFT JOIN classes c ON l.class_id = c.id
       LEFT JOIN (
         SELECT class_id, SUM(amount) AS total_fee
         FROM fee_structures
         WHERE year = $1
         GROUP BY class_id
       ) fs_sum ON fs_sum.class_id = l.class_id
       LEFT JOIN (
         SELECT learner_id, SUM(amount) AS total_paid
         FROM payments
         WHERE EXTRACT(YEAR FROM payment_date) = $1
         GROUP BY learner_id
       ) p_sum ON p_sum.learner_id = l.id
       WHERE ${dataWhere.join(' AND ')}
       ${sortClause}
       LIMIT $${allParams.length - 1} OFFSET $${allParams.length}`,
      allParams
    );

    const classes = await queryAll(`SELECT id, name FROM classes ORDER BY grade ASC, name ASC`);

    res.render('finance/balances.njk', {
      title: 'Learner Fee Balances',
      learners,
      page,
      totalPages,
      totalItems,
      baseUrl: '/finance/balances',
      search,
      selectedClass: classId,
      currentSort: sort,
      classes,
      currentYear
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /finance/reports - Finance reports by class and term
// ---------------------------------------------------------------------------
router.get('/reports', requireAuth, canViewFinance, async (req, res, next) => {
  try {
    const year = parseInt(req.query.year) || getCurrentSchoolYear();

    // Summary by payment method
    const methodsSummary = await queryAll(
      `SELECT method, COUNT(*) AS count, SUM(amount) AS total_amount
       FROM payments
       WHERE EXTRACT(YEAR FROM payment_date) = $1
       GROUP BY method
       ORDER BY total_amount DESC`,
      [year]
    );

    // Summary by term and class
    const termClassSummary = await queryAll(
      `SELECT fs.term, c.name AS class_name, fs.amount AS term_fee,
              COUNT(DISTINCT l.id) AS student_count,
              (fs.amount * COUNT(DISTINCT l.id)) AS projected_revenue
       FROM fee_structures fs
       JOIN classes c ON fs.class_id = c.id
       LEFT JOIN learners l ON l.class_id = c.id AND l.status = 'active'
       WHERE fs.year = $1
       GROUP BY fs.term, c.name, fs.amount
       ORDER BY fs.term ASC, c.name ASC`,
      [year]
    );

    // Monthly collection trend
    const monthlyTrend = await queryAll(
      `SELECT TO_CHAR(payment_date, 'Mon YYYY') AS month_label,
              EXTRACT(MONTH FROM payment_date) AS month_num,
              SUM(amount) AS monthly_total,
              COUNT(id) AS payment_count
       FROM payments
       WHERE EXTRACT(YEAR FROM payment_date) = $1
       GROUP BY month_label, month_num
       ORDER BY month_num ASC`,
      [year]
    );

    res.render('finance/overview.njk', {
      title: 'Finance Reports',
      viewTab: 'reports',
      currentYear: year,
      methodsSummary,
      termClassSummary,
      monthlyTrend
    });
  } catch (err) {
    next(err);
  }
});

router.get('/reports/monthly/:year/:month/pdf', requireAuth, canViewFinance, async (req, res, next) => {
  try {
    const year = Number(req.params.year);
    const month = Number(req.params.month);
    if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
      return res.status(400).render('error.njk', { title: 'Invalid report period', message: 'Choose a valid year and month for the finance report.', code: 400 });
    }
    const payments = await queryAll(
      `SELECT p.payment_date, p.amount, p.method, p.reference, p.fee_section,
              r.receipt_no, l.full_name AS learner_name, l.admission_no, c.name AS class_name,
              issuer.full_name AS received_by
       FROM payments p
       JOIN learners l ON l.id = p.learner_id
       LEFT JOIN classes c ON c.id = l.class_id
       LEFT JOIN receipts r ON r.payment_id = p.id
       LEFT JOIN profiles issuer ON issuer.id = r.issued_by
       WHERE EXTRACT(YEAR FROM p.payment_date) = $1 AND EXTRACT(MONTH FROM p.payment_date) = $2
       ORDER BY p.payment_date, l.full_name`,
      [year, month]
    );
    const pdf = await generateMonthlyFinancePdf({ year, month, payments });
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="Mary-Royal-Finance-${year}-${String(month).padStart(2, '0')}.pdf"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': String(pdf.length)
    }).send(pdf);
  } catch (error) { next(error); }
});

// ---------------------------------------------------------------------------
// GET /finance/class/:classId - Per-learner fee drill-down for a class
// ---------------------------------------------------------------------------
router.get('/class/:classId', requireAuth, canViewFinance, async (req, res, next) => {
  try {
    const { classId } = req.params;
    const currentYear = getCurrentSchoolYear();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = 25;
    const offset = (page - 1) * limit;
    const statusFilter = req.query.status || '';
    const search = (req.query.q || '').trim();

    const targetClass = await queryOne(`SELECT id, name, grade FROM classes WHERE id = $1`, [classId]);
    if (!targetClass) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Class not found.', code: 404 });
    }

    let where = [`l.class_id = $1`, `l.status = 'active'`];
    let params = [classId, currentYear];

    if (search) {
      params.push(`%${search}%`);
      where.push(`(l.full_name ILIKE $${params.length} OR l.admission_no ILIKE $${params.length})`);
    }

    const baseQuery = `
      FROM learners l
      LEFT JOIN classes c ON c.id = l.class_id
      LEFT JOIN (
        SELECT class_id, SUM(amount) AS total_fee
        FROM fee_structures WHERE year = $2 GROUP BY class_id
      ) fs ON fs.class_id = l.class_id
      LEFT JOIN (
        SELECT learner_id, SUM(amount) AS total_paid
        FROM payments WHERE EXTRACT(YEAR FROM payment_date) = $2 GROUP BY learner_id
      ) p ON p.learner_id = l.id
      WHERE ${where.join(' AND ')}
    `;

    // Apply status filter after computing status
    const learnerRows = await queryAll(
      `SELECT l.id, l.full_name, l.admission_no,
              COALESCE(fs.total_fee, 0) AS total_fee,
              COALESCE(p.total_paid, 0) AS total_paid,
              GREATEST(0, COALESCE(fs.total_fee, 0) - COALESCE(p.total_paid, 0)) AS balance
       ${baseQuery}
       ORDER BY l.full_name ASC`,
      params
    );

    // Compute status and filter client-side (simpler than nested SQL)
    const withStatus = learnerRows.map(r => {
      const fee = parseFloat(r.total_fee);
      const paid = parseFloat(r.total_paid);
      let status = 'Unpaid';
      if (paid >= fee && fee > 0) status = 'Paid';
      else if (paid > 0) status = 'Partial';
      return { ...r, payStatus: status };
    }).filter(r => !statusFilter || r.payStatus.toLowerCase() === statusFilter.toLowerCase());

    const totalItems = withStatus.length;
    const totalPages = Math.ceil(totalItems / limit);
    const learners = withStatus.slice(offset, offset + limit);

    res.render('finance/class-learners.njk', {
      title: `${targetClass.name} — Fee Summary`,
      targetClass,
      learners,
      currentYear,
      page,
      totalPages,
      totalItems,
      statusFilter,
      search,
      baseUrl: `/finance/class/${classId}`
    });
  } catch (err) {
    next(err);
  }
});

router.get('/class/:classId/balances.pdf', requireAuth, requireRole('director', 'accountant', 'developer'), async (req, res, next) => {
  try {
    const date = String(req.query.date || '');
    if (!isValidDateOnly(date)) {
      return res.status(400).render('error.njk', { title: 'Choose a date', message: 'Choose a valid date for the class balance report.', code: 400 });
    }
    const targetClass = await queryOne('SELECT name FROM classes WHERE id=$1', [req.params.classId]);
    if (!targetClass) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Class not found.', code: 404 });
    const year = Number(date.slice(0, 4));
    const rows = await queryAll(
      `SELECT learner.full_name, learner.admission_no,
              COALESCE(fees.total_fee,0) AS total_fee, COALESCE(paid.total_paid,0) AS total_paid
       FROM learners learner
       LEFT JOIN (SELECT class_id,SUM(amount) total_fee FROM fee_structures WHERE year=$2 GROUP BY class_id) fees ON fees.class_id=learner.class_id
       LEFT JOIN (SELECT learner_id,SUM(amount) total_paid FROM payments WHERE payment_date <= $3 AND EXTRACT(YEAR FROM payment_date)=$2 GROUP BY learner_id) paid ON paid.learner_id=learner.id
       WHERE learner.class_id=$1 AND learner.status='active' ORDER BY learner.full_name`, [req.params.classId, year, date]
    );
    const school = getSchoolIdentity();
    const logo = getSchoolCrestFilePath(school);
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 42, info: { Title: `${targetClass.name} fee balances as of ${date}`, Author: school.name } });
    const chunks = []; doc.on('data', chunk => chunks.push(chunk));
    const done = new Promise((resolve, reject) => { doc.once('end', () => resolve(Buffer.concat(chunks))); doc.once('error', reject); });
    const hasLogo = logo && require('fs').existsSync(logo);
    if (hasLogo) doc.image(logo, 42, 35, { fit: [42, 42] });
    doc.fillColor('#123B91').font('Helvetica-Bold').fontSize(18).text(school.name.toLocaleUpperCase('en'), hasLogo ? 96 : 42, 38);
    doc.fillColor('#172033').fontSize(14).text(`${targetClass.name} — Fee Balances`, 42, 100);
    doc.fillColor('#5D6B82').font('Helvetica').fontSize(9).text(`Balances as at ${date} · School year ${year}`, 42, 121);
    let y = 155; const columns = [42, 72, 330, 455, 580, 705];
    doc.fillColor('#123B91').font('Helvetica-Bold').fontSize(8);
    ['#','Learner','Admission no.','Expected','Paid','Balance'].forEach((label, index) => doc.text(label, columns[index], y, { width: index === 1 ? 240 : 110 }));
    y += 18; doc.moveTo(42, y).lineTo(800, y).strokeColor('#CBD5E1').stroke();
    let expectedTotal = 0, paidTotal = 0;
    rows.forEach((row, index) => {
      if (y > 520) { doc.addPage(); y = 48; }
      const expected = Number(row.total_fee || 0), paid = Number(row.total_paid || 0); expectedTotal += expected; paidTotal += paid;
      doc.fillColor('#172033').font('Helvetica').fontSize(8);
      [String(index + 1), row.full_name, row.admission_no || '—', `KES ${expected.toLocaleString('en-KE')}`, `KES ${paid.toLocaleString('en-KE')}`, `KES ${Math.max(0, expected-paid).toLocaleString('en-KE')}`].forEach((value, cell) => doc.text(value, columns[cell], y, { width: cell === 1 ? 240 : 110, ellipsis: true }));
      y += 17;
    });
    doc.moveTo(42, y + 4).lineTo(800, y + 4).strokeColor('#CBD5E1').stroke();
    doc.fillColor('#123B91').font('Helvetica-Bold').fontSize(9).text(`Totals · Expected KES ${expectedTotal.toLocaleString('en-KE')} · Paid KES ${paidTotal.toLocaleString('en-KE')} · Due KES ${Math.max(0, expectedTotal-paidTotal).toLocaleString('en-KE')}`, 42, y + 12);
    doc.end(); const pdf = await done;
    res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store' }).attachment(`fee-balances-${String(targetClass.name).replace(/[^A-Za-z0-9_-]/g,'-')}-${date}.pdf`).send(pdf);
  } catch (err) { next(err); }
});

module.exports = router;
module.exports.generateReceiptNumber = generateReceiptNumber;
