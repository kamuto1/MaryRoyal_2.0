const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll } = require('../db/connection');
const { requireAuth, canViewPayroll, logAudit } = require('../middleware/auth');

// Helper to sum numeric values inside a JSON object/dict
function sumJsonValues(obj) {
  if (!obj || typeof obj !== 'object') return 0;
  return Object.values(obj).reduce((sum, val) => {
    const num = parseFloat(val);
    return sum + (isNaN(num) ? 0 : num);
  }, 0);
}

// ---------------------------------------------------------------------------
// GET /payroll - List staff payroll summaries
// Roles: canViewPayroll
// ---------------------------------------------------------------------------
router.get('/', requireAuth, canViewPayroll, async (req, res, next) => {
  try {
    const staffList = await queryAll(
      `SELECT p.id, p.full_name, p.username, p.role, p.phone, p.email,
              sp.id AS payroll_id, sp.kra_pin, sp.nssf_no, sp.sha_no,
              sp.bank_name, sp.bank_account, sp.basic_salary,
              sp.allowances, sp.deductions, sp.updated_at AS last_updated
       FROM profiles p
       LEFT JOIN staff_payroll sp ON sp.staff_id = p.id
       WHERE p.role IN ('teacher', 'head_teacher', 'deputy', 'secretary', 'accountant', 'director')
         AND p.status = 'active'
       ORDER BY p.full_name ASC`
    );

    // Compute totals for each staff
    let totalPayrollBasic = 0;
    let totalPayrollNet = 0;

    const enrichedStaff = staffList.map(s => {
      const basic = parseFloat(s.basic_salary || 0);
      const totalAllowances = sumJsonValues(s.allowances);
      const totalDeductions = sumJsonValues(s.deductions);
      const netSalary = Math.max(0, basic + totalAllowances - totalDeductions);

      totalPayrollBasic += basic;
      totalPayrollNet += netSalary;

      return {
        ...s,
        basic_salary: basic,
        total_allowances: totalAllowances,
        total_deductions: totalDeductions,
        net_salary: netSalary
      };
    });

    res.render('payroll/list.njk', {
      title: 'Staff Payroll Directory',
      staff: enrichedStaff,
      totalCount: enrichedStaff.length,
      totalPayrollBasic,
      totalPayrollNet,
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /payroll/:staffId - Staff payroll detail
// ---------------------------------------------------------------------------
router.get('/:staffId', requireAuth, canViewPayroll, async (req, res, next) => {
  try {
    const { staffId } = req.params;

    const staff = await queryOne(
      `SELECT p.id, p.full_name, p.username, p.role, p.phone, p.email, p.status,
              sp.id AS payroll_id, sp.kra_pin, sp.nssf_no, sp.sha_no,
              sp.bank_name, sp.bank_account, sp.basic_salary,
              sp.allowances, sp.deductions, sp.updated_at AS last_updated
       FROM profiles p
       LEFT JOIN staff_payroll sp ON sp.staff_id = p.id
       WHERE p.id = $1`,
      [staffId]
    );

    if (!staff) {
      return res.status(404).render('error.njk', {
        title: 'Staff Member Not Found',
        message: 'The requested staff member was not found.',
        code: 404
      });
    }

    const basic = parseFloat(staff.basic_salary || 0);
    const allowances = staff.allowances || {};
    const deductions = staff.deductions || {};
    const totalAllowances = sumJsonValues(allowances);
    const totalDeductions = sumJsonValues(deductions);
    const netSalary = Math.max(0, basic + totalAllowances - totalDeductions);

    res.render('payroll/detail.njk', {
      title: `Payroll: ${staff.full_name}`,
      staff: {
        ...staff,
        basic_salary: basic,
        allowances,
        deductions,
        total_allowances: totalAllowances,
        total_deductions: totalDeductions,
        net_salary: netSalary
      },
      flash_success: req.query.success || null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /payroll/:staffId - Update payroll info
// ---------------------------------------------------------------------------
router.post('/:staffId', requireAuth, canViewPayroll, async (req, res, next) => {
  try {
    const { staffId } = req.params;
    const {
      kra_pin,
      nssf_no,
      sha_no,
      bank_name,
      bank_account,
      basic_salary,
      allowance_house,
      allowance_commuter,
      allowance_responsibility,
      allowance_other,
      deduction_paye,
      deduction_nssf,
      deduction_sha,
      deduction_housing_levy,
      deduction_other
    } = req.body;

    const parsedBasic = parseFloat(basic_salary) || 0;

    const allowances = {
      house: parseFloat(allowance_house) || 0,
      commuter: parseFloat(allowance_commuter) || 0,
      responsibility: parseFloat(allowance_responsibility) || 0,
      other: parseFloat(allowance_other) || 0
    };

    const deductions = {
      paye: parseFloat(deduction_paye) || 0,
      nssf: parseFloat(deduction_nssf) || 0,
      sha: parseFloat(deduction_sha) || 0,
      housing_levy: parseFloat(deduction_housing_levy) || 0,
      other: parseFloat(deduction_other) || 0
    };

    // Check existing
    const existing = await queryOne(
      `SELECT * FROM staff_payroll WHERE staff_id = $1`,
      [staffId]
    );

    let resultId;
    if (existing) {
      await query(
        `UPDATE staff_payroll
         SET kra_pin = $1, nssf_no = $2, sha_no = $3, bank_name = $4,
             bank_account = $5, basic_salary = $6, allowances = $7,
             deductions = $8, updated_at = NOW()
         WHERE staff_id = $9`,
        [
          kra_pin ? kra_pin.trim() : null,
          nssf_no ? nssf_no.trim() : null,
          sha_no ? sha_no.trim() : null,
          bank_name ? bank_name.trim() : null,
          bank_account ? bank_account.trim() : null,
          parsedBasic,
          JSON.stringify(allowances),
          JSON.stringify(deductions),
          staffId
        ]
      );
      resultId = existing.id;
      await logAudit(
        req.session.user.id,
        'UPDATE_PAYROLL',
        'staff_payroll',
        resultId,
        existing,
        { kra_pin, nssf_no, sha_no, bank_name, bank_account, basic_salary: parsedBasic, allowances, deductions }
      );
    } else {
      const inserted = await queryOne(
        `INSERT INTO staff_payroll (staff_id, kra_pin, nssf_no, sha_no, bank_name, bank_account, basic_salary, allowances, deductions)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          staffId,
          kra_pin ? kra_pin.trim() : null,
          nssf_no ? nssf_no.trim() : null,
          sha_no ? sha_no.trim() : null,
          bank_name ? bank_name.trim() : null,
          bank_account ? bank_account.trim() : null,
          parsedBasic,
          JSON.stringify(allowances),
          JSON.stringify(deductions)
        ]
      );
      resultId = inserted.id;
      await logAudit(
        req.session.user.id,
        'CREATE_PAYROLL',
        'staff_payroll',
        resultId,
        null,
        { kra_pin, nssf_no, sha_no, bank_name, bank_account, basic_salary: parsedBasic, allowances, deductions }
      );
    }

    res.redirect(`/payroll/${staffId}?success=Payroll+information+updated+successfully`);
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /payroll/:staffId/slip - Printable staff information slip
// ---------------------------------------------------------------------------
router.get('/:staffId/slip', requireAuth, canViewPayroll, async (req, res, next) => {
  try {
    const { staffId } = req.params;

    const staff = await queryOne(
      `SELECT p.id, p.full_name, p.username, p.role, p.phone, p.email,
              sp.kra_pin, sp.nssf_no, sp.sha_no, sp.bank_name, sp.bank_account,
              sp.basic_salary, sp.allowances, sp.deductions, sp.updated_at
       FROM profiles p
       LEFT JOIN staff_payroll sp ON sp.staff_id = p.id
       WHERE p.id = $1`,
      [staffId]
    );

    if (!staff) {
      return res.status(404).render('error.njk', {
        title: 'Staff Member Not Found',
        message: 'The requested staff member was not found.',
        code: 404
      });
    }

    const basic = parseFloat(staff.basic_salary || 0);
    const allowances = staff.allowances || {};
    const deductions = staff.deductions || {};
    const totalAllowances = sumJsonValues(allowances);
    const totalDeductions = sumJsonValues(deductions);
    const grossSalary = basic + totalAllowances;
    const netSalary = Math.max(0, grossSalary - totalDeductions);

    res.render('payroll/slip.njk', {
      title: `Payslip - ${staff.full_name}`,
      staff: {
        ...staff,
        basic_salary: basic,
        allowances,
        deductions,
        total_allowances: totalAllowances,
        total_deductions: totalDeductions,
        gross_salary: grossSalary,
        net_salary: netSalary
      },
      currentDate: new Date().toLocaleDateString('en-KE', { month: 'long', year: 'numeric' })
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
