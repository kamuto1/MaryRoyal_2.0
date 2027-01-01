'use strict';

const express = require('express');
const router = express.Router();
const { requireAuth, requireRole, logAudit } = require('../middleware/auth');
const { queryOne } = require('../db/connection');
const { getCurrentSchoolYear } = require('../lib/school-year');
const {
  AcademicCalendarValidationError,
  getCalendarPageData,
  runAcademicCalendarAutomation,
  saveLearnerPlacement,
  validateAndSaveCalendar
} = require('../lib/academic-calendar');

const CALENDAR_ROLES = ['director', 'head_teacher', 'deputy', 'senior_teacher'];
const EDIT_TERM_ROLES = ['director', 'head_teacher', 'deputy', 'senior_teacher'];
const EDIT_PLACEMENT_ROLES = ['director', 'head_teacher'];

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function formTerms(body) {
  return [1, 2, 3].map(term => ({
    term,
    starts_on: String(body[`term${term}_start`] || ''),
    ends_on: String(body[`term${term}_end`] || '')
  }));
}

function makeFormTerms(terms) {
  return [1, 2, 3].map(term => {
    const existing = (terms || []).find(item => Number(item.term) === term);
    return {
      term,
      starts_on: existing?.starts_on ? String(existing.starts_on).slice(0, 10) : '',
      ends_on: existing?.ends_on ? String(existing.ends_on).slice(0, 10) : ''
    };
  });
}

async function renderCalendar(res, schoolYear, options = {}) {
  const data = await getCalendarPageData(schoolYear);
  const terms = makeFormTerms(options.formTerms || data.terms);
  const placementOptions = Object.fromEntries(data.promotionRecords.map(record => {
    let targetName = null;
    if (Number(record.from_grade) === 0) {
      const currentName = String(record.from_class_name || '').trim().toUpperCase().replace(/[\s-]+/g, '');
      targetName = { PG: 'PP1', PP1: 'PP2' }[currentName] || null;
    }
    return [
      record.id,
      data.classes.filter(klass => Number(klass.grade) === Number(record.to_grade)
        && (!targetName || String(klass.name || '').trim().toUpperCase().replace(/[\s-]+/g, '') === targetName))
    ];
  }));

  return res.render('academic-calendar.njk', {
    title: 'Academic Calendar & Progression',
    ...data,
    terms,
    configuredTerms: data.terms,
    placementOptions,
    canEdit: EDIT_TERM_ROLES.includes(res.locals.user?.role),
    canManagePromotion: EDIT_PLACEMENT_ROLES.includes(res.locals.user?.role),
    autoPromoteValue: options.autoPromoteValue ?? Boolean(data.yearRow?.auto_promote),
    formError: options.formError || null,
    flash_success: options.flash_success || null,
    flash_error: options.flash_error || null
  });
}

router.get('/', requireAuth, requireRole(...CALENDAR_ROLES), async (req, res, next) => {
  try {
    const requestedYear = Number.parseInt(req.query.year, 10);
    const year = Number.isInteger(requestedYear) && requestedYear >= 2020 && requestedYear <= 2100
      ? requestedYear
      : getCurrentSchoolYear();
    return await renderCalendar(res, year, {
      flash_success: req.query.saved === '1' ? 'Academic term dates saved. The calendar will update automatically.' : null,
      flash_error: req.query.error || null
    });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireAuth, requireRole(...EDIT_TERM_ROLES), async (req, res, next) => {
  try {
    const terms = formTerms(req.body);
    const schoolYear = req.body.school_year;
    const requestedYear = Number.parseInt(schoolYear, 10);
    const currentYearSettings = ['deputy', 'senior_teacher'].includes(req.session.user.role) && Number.isInteger(requestedYear)
      ? await queryOne(`SELECT auto_promote FROM school_academic_years WHERE school_year = $1`, [requestedYear])
      : null;
    const autoPromote = ['deputy', 'senior_teacher'].includes(req.session.user.role)
      ? Boolean(currentYearSettings?.auto_promote)
      : req.body.auto_promote === 'on';
    const saved = await validateAndSaveCalendar({
      schoolYear,
      terms,
      autoPromote,
      actorId: req.session.user.id
    });
    await logAudit(req.session.user.id, 'UPDATE_ACADEMIC_CALENDAR',
      'school_academic_years', null, null, {
        school_year: saved.schoolYear,
        auto_promote: autoPromote,
        terms: terms.map(({ term, starts_on, ends_on }) => ({ term, starts_on, ends_on }))
      });
    await runAcademicCalendarAutomation();
    return res.redirect(`/academic-calendar?year=${saved.schoolYear}&saved=1`);
  } catch (err) {
    if (err instanceof AcademicCalendarValidationError) {
      const year = Number.parseInt(req.body.school_year, 10) || getCurrentSchoolYear();
      const page = await renderCalendar(res.status(400), year, {
        formTerms: formTerms(req.body),
        autoPromoteValue: req.body.auto_promote === 'on',
        formError: err.message
      });
      return page;
    }
    return next(err);
  }
});

router.post('/placements/:id', requireAuth, requireRole(...EDIT_PLACEMENT_ROLES), async (req, res, next) => {
  try {
    if (!isUuid(req.params.id) || !isUuid(String(req.body.class_id || ''))) {
      return res.status(400).render('error.njk', {
        title: 'Invalid Placement',
        message: 'Select a valid next-grade class.',
        code: 400
      });
    }
    const placement = await saveLearnerPlacement({
      recordId: req.params.id,
      classId: req.body.class_id,
      actorId: req.session.user.id
    });
    await logAudit(req.session.user.id, 'RESOLVE_LEARNER_PROMOTION_PLACEMENT',
      'learner_promotion_records', req.params.id, { outcome: 'needs_placement' }, {
        outcome: 'promoted',
        school_year: placement.schoolYear,
        to_class_id: placement.toClassId
      });
    await runAcademicCalendarAutomation();
    return res.redirect(`/academic-calendar?year=${placement.schoolYear}&placed=1`);
  } catch (err) {
    if (err instanceof AcademicCalendarValidationError) {
      return res.redirect(`/academic-calendar?error=${encodeURIComponent(err.message)}`);
    }
    return next(err);
  }
});

module.exports = router;
