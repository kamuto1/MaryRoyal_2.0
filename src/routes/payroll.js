const express = require('express');
const router = express.Router();
const path = require('node:path');
const fs = require('node:fs');
const PDFDocument = require('pdfkit');
const { query, queryOne, queryAll } = require('../db/connection');
const { requireAuth, canViewPayroll, logAudit } = require('../middleware/auth');
const { getSchoolCrestFilePath, getSchoolIdentity } = require('../lib/school-identity');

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
       WHERE p.role IN ('teacher', 'senior_teacher', 'head_teacher', 'deputy', 'secretary', 'accountant', 'director')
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
      currentDate: new Date().toLocaleDateString('en-KE', { month: 'long', year: 'numeric' }),
      returnTo: /^\/payroll(?:\/[0-9a-f-]+)?(?:\?.*)?$/i.test(String(req.query.return_to || '')) ? String(req.query.return_to) : `/payroll/${staffId}`
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:staffId/slip.pdf', requireAuth, canViewPayroll, async (req, res, next) => {
  try {
    const staff = await queryOne(`SELECT p.full_name,p.role,p.phone,p.email,sp.kra_pin,sp.nssf_no,sp.sha_no,sp.bank_name,sp.bank_account,
      sp.basic_salary,sp.allowances,sp.deductions FROM profiles p LEFT JOIN staff_payroll sp ON sp.staff_id=p.id WHERE p.id=$1`, [req.params.staffId]);
    if (!staff) return res.status(404).render('error.njk', { title: 'Staff Member Not Found', message: 'The requested staff member was not found.', code: 404 });
    const allowances = staff.allowances || {};
    const deductions = staff.deductions || {};
    const basic = Number(staff.basic_salary || 0);
    const allowanceTotal = sumJsonValues(allowances);
    const deductionTotal = sumJsonValues(deductions);
    const school = getSchoolIdentity();
    const logo = getSchoolCrestFilePath(school);
    const doc = new PDFDocument({ size: 'A4', margin: 46, info: { Title: `Payslip - ${staff.full_name}`, Author: school.name } });
    const chunks = []; doc.on('data', chunk => chunks.push(chunk));
    const complete = new Promise((resolve, reject) => { doc.once('end', () => resolve(Buffer.concat(chunks))); doc.once('error', reject); });
    const hasLogo = logo && fs.existsSync(logo);
    if (hasLogo) doc.image(logo, 46, 40, { fit: [54, 54] });
    const headingX = hasLogo ? 112 : 46;
    doc.fillColor('#1748C8').font('Helvetica-Bold').fontSize(18).text(school.name.toLocaleUpperCase('en'), headingX, 43);
    doc.fillColor('#596B85').font('Helvetica').fontSize(9).text([school.address, school.phone, school.email].filter(Boolean).join(' · '), headingX, 68, { width: 438, ellipsis: true });
    doc.moveTo(46, 110).lineTo(550, 110).strokeColor('#1748C8').lineWidth(2).stroke();
    doc.fillColor('#18243A').font('Helvetica-Bold').fontSize(17).text('STAFF PAYSLIP', 46, 130);
    doc.fillColor('#596B85').font('Helvetica').fontSize(9).text(new Date().toLocaleDateString('en-KE', { month: 'long', year: 'numeric' }), 46, 154);
    const money = value => `KES ${Number(value || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const field = (label, value, x, y, w = 242) => {
      doc.roundedRect(x, y, w, 44, 6).fillAndStroke('#EEF3FF', '#D8E1F0');
      doc.fillColor('#596B85').font('Helvetica-Bold').fontSize(7).text(label.toUpperCase(), x + 10, y + 8, { width: w - 20 });
      doc.fillColor('#18243A').font('Helvetica').fontSize(10).text(String(value || '—'), x + 10, y + 21, { width: w - 20 });
    };
    field('Staff member', staff.full_name, 46, 184);
    field('Position', String(staff.role || '').replace(/_/g, ' '), 304, 184);
    field('Basic salary', money(basic), 46, 238);
    field('Allowances', money(allowanceTotal), 304, 238);
    field('Deductions', money(deductionTotal), 46, 292);
    field('Net pay', money(Math.max(0, basic + allowanceTotal - deductionTotal)), 304, 292);
    doc.fillColor('#1748C8').font('Helvetica-Bold').fontSize(10).text('PAY DETAILS', 46, 360);
    let y = 382;
    for (const [label, amount] of Object.entries(allowances)) {
      doc.fillColor('#18243A').font('Helvetica').fontSize(9).text(`Allowance · ${label.replace(/_/g, ' ')}`, 52, y, { width: 360 });
      doc.text(money(amount), 420, y, { width: 125, align: 'right' }); y += 20;
    }
    for (const [label, amount] of Object.entries(deductions)) {
      doc.fillColor('#18243A').font('Helvetica').fontSize(9).text(`Deduction · ${label.replace(/_/g, ' ')}`, 52, y, { width: 360 });
      doc.text(`-${money(amount)}`, 420, y, { width: 125, align: 'right' }); y += 20;
    }
    doc.moveTo(46, Math.min(y + 12, 700)).lineTo(550, Math.min(y + 12, 700)).strokeColor('#D8E1F0').stroke();
    doc.fillColor('#596B85').font('Helvetica').fontSize(8).text(`Confidential staff record · Generated by the ${school.name} management system`, 46, 746, { width: 504, align: 'center' });
    doc.end();
    const buffer = await complete;
    const filename = String(staff.full_name || 'staff').normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
    res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store' }).attachment(`${filename}-payslip.pdf`).send(buffer);
  } catch (error) { next(error); }
});

module.exports = router;
