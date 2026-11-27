'use strict';

const { pool, queryAll, queryOne, transaction } = require('../db/connection');
const {
  CURRENT_SCHOOL_YEAR,
  getCurrentSchoolYear,
  setCurrentSchoolYear
} = require('./school-year');

const LEARNER_GRADES = Array.from({ length: 9 }, (_, index) => index + 1);
const EYE_NEXT_CLASS = new Map([
  ['PG', { name: 'PP1', grade: 0 }],
  ['PP1', { name: 'PP2', grade: 0 }],
  ['PP2', { grade: 1 }]
]);

class AcademicCalendarValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AcademicCalendarValidationError';
  }
}

function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function normalizedClassName(value) {
  return String(value || '').trim().toUpperCase().replace(/[\s-]+/g, '');
}

function selectTargetClass(source, targetGrade, targetName, classes) {
  let candidates = classes.filter(klass => Number(klass.grade) === targetGrade);
  if (targetName) {
    candidates = candidates.filter(klass => normalizedClassName(klass.name) === targetName);
  }
  if (source.stream) {
    const sameStream = candidates.filter(klass =>
      String(klass.stream || '').trim().toLowerCase() === String(source.stream).trim().toLowerCase()
    );
    if (sameStream.length === 1) return sameStream[0];
  }
  return candidates.length === 1 ? candidates[0] : null;
}

function nextPlacement(source, classes) {
  if (!source.class_id || source.grade == null) {
    return { outcome: 'needs_placement', target: null, targetGrade: null, detail: 'Learner is not assigned to a class with a configured grade.' };
  }

  const grade = Number(source.grade);
  if (grade === 9) {
    return { outcome: 'graduated', target: null, targetGrade: 9, detail: 'Completed Grade 9.' };
  }
  if (grade === 0) {
    const eyeStep = EYE_NEXT_CLASS.get(normalizedClassName(source.class_name));
    if (!eyeStep) {
      return { outcome: 'needs_placement', target: null, targetGrade: null, detail: 'Early-years class name is not mapped to a next class.' };
    }
    const target = selectTargetClass(source, eyeStep.grade, eyeStep.name, classes);
    return target
      ? { outcome: 'promoted', target, targetGrade: eyeStep.grade, detail: null }
      : { outcome: 'needs_placement', target: null, targetGrade: eyeStep.grade, detail: 'No unambiguous next early-years class is configured.' };
  }
  if (!LEARNER_GRADES.includes(grade)) {
    return { outcome: 'needs_placement', target: null, targetGrade: null, detail: 'Current class grade is outside the configured school progression.' };
  }

  const targetGrade = grade + 1;
  const target = selectTargetClass(source, targetGrade, null, classes);
  return target
    ? { outcome: 'promoted', target, targetGrade, detail: null }
    : { outcome: 'needs_placement', target: null, targetGrade, detail: `No unambiguous Grade ${targetGrade} class is configured.` };
}

async function validateAndSaveCalendar({ schoolYear, terms, autoPromote, actorId }) {
  const year = Number(schoolYear);
  if (!Number.isInteger(year) || year < 2020 || year > 2100) {
    throw new AcademicCalendarValidationError('Enter an academic year between 2020 and 2100.');
  }
  if (!Array.isArray(terms) || terms.length !== 3
      || terms.some((term, index) => Number(term.term) !== index + 1
        || !isIsoDate(term.starts_on) || !isIsoDate(term.ends_on)
        || term.starts_on > term.ends_on)) {
    throw new AcademicCalendarValidationError('Enter a valid start and end date for all three terms.');
  }
  for (let index = 1; index < terms.length; index += 1) {
    if (terms[index].starts_on <= terms[index - 1].ends_on) {
      throw new AcademicCalendarValidationError('Term dates must be in order and must not overlap.');
    }
  }

  const todayRow = await queryOne(
    `SELECT (NOW() AT TIME ZONE 'Africa/Nairobi')::date::text AS today`
  );
  if (autoPromote && terms[2].ends_on <= todayRow.today) {
    throw new AcademicCalendarValidationError(
      'Automatic promotion can only be enabled before the end of Term 3. This avoids an unexpected catch-up promotion.'
    );
  }

  await transaction(async client => {
    const existing = await client.query(
      `SELECT promotion_processed_at FROM school_academic_years WHERE school_year = $1 FOR UPDATE`,
      [year]
    );
    if (existing.rows[0]?.promotion_processed_at) {
      throw new AcademicCalendarValidationError('This academic year has already been processed and its dates are locked.');
    }

    await client.query(
      `INSERT INTO school_academic_years (school_year, auto_promote, created_by, updated_by)
       VALUES ($1, $2, $3, $3)
       ON CONFLICT (school_year) DO UPDATE
         SET auto_promote = EXCLUDED.auto_promote,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()`,
      [year, Boolean(autoPromote), actorId]
    );

    for (const term of terms) {
      await client.query(
        `INSERT INTO school_academic_terms (school_year, term, starts_on, ends_on, status)
         VALUES ($1, $2, $3, $4, 'scheduled')
         ON CONFLICT (school_year, term) DO UPDATE
           SET starts_on = EXCLUDED.starts_on,
               ends_on = EXCLUDED.ends_on,
               status = 'scheduled',
               updated_at = NOW()`,
        [year, Number(term.term), term.starts_on, term.ends_on]
      );
    }
  });

  return { schoolYear: year, terms };
}

async function currentSchoolYearForDate(client, today) {
  const current = await client.query(
    `SELECT school_year FROM school_academic_terms
     WHERE starts_on <= $1::date AND ends_on >= $1::date
     ORDER BY school_year DESC, term DESC
     LIMIT 1`,
    [today]
  );
  if (current.rows[0]) return Number(current.rows[0].school_year);

  const latestStarted = await client.query(
    `SELECT school_year, term, ends_on FROM school_academic_terms
     WHERE starts_on <= $1::date
     ORDER BY starts_on DESC, school_year DESC, term DESC
     LIMIT 1`,
    [today]
  );
  if (latestStarted.rows[0]) {
    const previous = latestStarted.rows[0];
    if (Number(previous.term) === 3 && previous.ends_on < today) {
      const upcoming = await client.query(
        `SELECT school_year FROM school_academic_terms
         WHERE starts_on > $1::date
         ORDER BY starts_on ASC, school_year ASC, term ASC
         LIMIT 1`,
        [today]
      );
      return Number(upcoming.rows[0]?.school_year || Number(previous.school_year) + 1);
    }
    return Number(previous.school_year);
  }

  const upcoming = await client.query(
    `SELECT school_year FROM school_academic_terms
     WHERE starts_on > $1::date
     ORDER BY starts_on ASC, school_year ASC, term ASC
     LIMIT 1`,
    [today]
  );
  return Number(upcoming.rows[0]?.school_year || CURRENT_SCHOOL_YEAR);
}

async function refreshCurrentSchoolYear() {
  const client = await pool.connect();
  try {
    const dateResult = await client.query(
      `SELECT (NOW() AT TIME ZONE 'Africa/Nairobi')::date::text AS today`
    );
    const year = await currentSchoolYearForDate(client, dateResult.rows[0].today);
    setCurrentSchoolYear(year);
    return year;
  } finally {
    client.release();
  }
}

async function promotionForYear(client, schoolYear) {
  const classRows = await client.query(
    `SELECT id, name, grade, stream, section FROM classes WHERE grade IS NOT NULL`
  );
  const classes = classRows.rows;
  const learnerRows = await client.query(
    `SELECT learner.id, learner.class_id, klass.grade, klass.name AS class_name,
            klass.stream, klass.section
     FROM learners learner
     LEFT JOIN classes klass ON klass.id = learner.class_id
     WHERE learner.status = 'active'
     ORDER BY learner.admission_no ASC`
  );
  const totals = { promoted: 0, graduated: 0, needs_placement: 0 };

  for (const learner of learnerRows.rows) {
    const existing = await client.query(
      `SELECT 1 FROM learner_promotion_records WHERE learner_id = $1 AND school_year = $2`,
      [learner.id, schoolYear]
    );
    if (existing.rowCount) continue;

    const placement = nextPlacement(learner, classes);
    let outcome = placement.outcome;
    let targetClass = placement.target;
    let detail = placement.detail;

    if (outcome === 'promoted') {
      const moved = await client.query(
        `UPDATE learners SET class_id = $1, updated_at = NOW()
         WHERE id = $2 AND status = 'active' AND class_id IS NOT DISTINCT FROM $3`,
        [targetClass.id, learner.id, learner.class_id]
      );
      if (moved.rowCount !== 1) {
        outcome = 'needs_placement';
        targetClass = null;
        detail = 'Learner class changed while the annual progression was being processed.';
      }
    } else if (outcome === 'graduated') {
      const graduated = await client.query(
        `UPDATE learners SET status = 'graduated', updated_at = NOW()
         WHERE id = $1 AND status = 'active' AND class_id IS NOT DISTINCT FROM $2`,
        [learner.id, learner.class_id]
      );
      if (graduated.rowCount !== 1) {
        outcome = 'needs_placement';
        detail = 'Learner record changed while the annual progression was being processed.';
      }
    }

    await client.query(
      `INSERT INTO learner_promotion_records
         (learner_id, school_year, from_class_id, to_class_id, from_grade, to_grade, outcome, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        learner.id, schoolYear, learner.class_id, targetClass?.id || null,
        learner.grade == null ? null : Number(learner.grade),
        placement.targetGrade,
        outcome,
        detail
      ]
    );
    totals[outcome] += 1;
  }
  return totals;
}

async function runAcademicCalendarAutomation(options = {}) {
  const client = await pool.connect();
  let result = { processedYears: [], skipped: false };
  try {
    await client.query('BEGIN');
    const lock = await client.query(
      `SELECT pg_try_advisory_xact_lock(741203, 6901) AS acquired`
    );
    if (!lock.rows[0].acquired) {
      await client.query('ROLLBACK');
      return { ...result, skipped: true };
    }

    const dateResult = options.today
      ? { rows: [{ today: options.today }] }
      : await client.query(`SELECT (NOW() AT TIME ZONE 'Africa/Nairobi')::date::text AS today`);
    const today = dateResult.rows[0].today;
    if (!isIsoDate(today)) throw new Error('Academic calendar automation received an invalid school date.');

    await client.query(
      `UPDATE school_academic_terms
       SET status = CASE
         WHEN ends_on < $1::date THEN 'completed'
         WHEN starts_on <= $1::date AND ends_on >= $1::date THEN 'current'
         ELSE 'scheduled'
       END,
       updated_at = NOW()
       WHERE status IS DISTINCT FROM CASE
         WHEN ends_on < $1::date THEN 'completed'
         WHEN starts_on <= $1::date AND ends_on >= $1::date THEN 'current'
         ELSE 'scheduled'
       END`,
      [today]
    );

    const dueYears = await client.query(
      `SELECT year.school_year
       FROM school_academic_years year
       JOIN school_academic_terms final_term
         ON final_term.school_year = year.school_year AND final_term.term = 3
       WHERE year.auto_promote = TRUE
         AND year.promotion_processed_at IS NULL
         AND final_term.ends_on < $1::date
         AND (SELECT COUNT(*) FROM school_academic_terms term
              WHERE term.school_year = year.school_year) = 3
       ORDER BY year.school_year ASC
       FOR UPDATE OF year`,
      [today]
    );

    for (const row of dueYears.rows) {
      const year = Number(row.school_year);
      const totals = await promotionForYear(client, year);
      await client.query(
        `UPDATE school_academic_years
         SET promotion_processed_at = NOW(),
             promotion_promoted_count = $2,
             promotion_graduated_count = $3,
             promotion_needs_placement_count = $4,
             updated_at = NOW()
         WHERE school_year = $1`,
        [year, totals.promoted, totals.graduated, totals.needs_placement]
      );
      result.processedYears.push({ schoolYear: year, ...totals });
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  await refreshCurrentSchoolYear();
  return result;
}

async function getCalendarPageData(schoolYear) {
  const year = Number(schoolYear);
  const yearRow = await queryOne(
    `SELECT school_year, auto_promote, promotion_processed_at,
            promotion_promoted_count, promotion_graduated_count,
            promotion_needs_placement_count
     FROM school_academic_years WHERE school_year = $1`,
    [year]
  );
  const terms = await queryAll(
    `SELECT school_year, term, starts_on::text AS starts_on,
            ends_on::text AS ends_on, status
     FROM school_academic_terms WHERE school_year = $1
     ORDER BY term ASC`,
    [year]
  );
  const todayRow = await queryOne(
    `SELECT (NOW() AT TIME ZONE 'Africa/Nairobi')::date::text AS today`
  );
  const today = todayRow.today;
  const currentTerm = terms.find(term => term.starts_on <= today && term.ends_on >= today) || null;
  const nextTerm = terms.find(term => term.starts_on > today) || null;
  const promotionRecords = await queryAll(
    `SELECT record.id, record.learner_id, learner.full_name, learner.admission_no,
            record.from_class_id, source.name AS from_class_name, record.from_grade,
            record.to_class_id, target.name AS to_class_name, record.to_grade,
            record.outcome, record.detail, record.processed_at,
            record.resolved_by, record.resolved_at
     FROM learner_promotion_records record
     JOIN learners learner ON learner.id = record.learner_id
     LEFT JOIN classes source ON source.id = record.from_class_id
     LEFT JOIN classes target ON target.id = record.to_class_id
     WHERE record.school_year = $1
     ORDER BY CASE WHEN record.outcome = 'needs_placement' THEN 0 ELSE 1 END,
              learner.full_name ASC`,
    [year]
  );
  const classes = await queryAll(
    `SELECT id, name, grade, stream, section FROM classes ORDER BY grade ASC, name ASC`
  );

  return {
    schoolYear: year,
    currentSchoolYear: getCurrentSchoolYear(),
    today,
    yearRow,
    terms,
    currentTerm,
    nextTerm,
    promotionRecords,
    classes
  };
}

async function saveLearnerPlacement({ recordId, classId, actorId }) {
  return transaction(async client => {
    const selected = await client.query(
      `SELECT record.id, record.learner_id, record.school_year, record.from_class_id,
              record.from_grade, record.to_grade, record.outcome,
              source.name AS from_class_name, learner.class_id AS actual_class_id,
              learner.status AS learner_status
       FROM learner_promotion_records record
       JOIN learners learner ON learner.id = record.learner_id
       LEFT JOIN classes source ON source.id = record.from_class_id
       WHERE record.id = $1
       FOR UPDATE OF record, learner`,
      [recordId]
    );
    const record = selected.rows[0];
    if (!record || record.outcome !== 'needs_placement' || record.learner_status !== 'active') {
      throw new AcademicCalendarValidationError('This learner does not have an active placement to resolve.');
    }
    if (record.actual_class_id !== record.from_class_id) {
      throw new AcademicCalendarValidationError('The learner class changed after the placement was reviewed. Refresh and check the learner record.');
    }

    const target = await client.query(
      `SELECT id, name, grade FROM classes WHERE id = $1`,
      [classId]
    );
    const expectedEarlyClass = Number(record.from_grade) === 0
      ? EYE_NEXT_CLASS.get(normalizedClassName(record.from_class_name))?.name
      : null;
    if (!target.rows[0]
        || Number(target.rows[0].grade) !== Number(record.to_grade)
        || (expectedEarlyClass
          && normalizedClassName(target.rows[0].name) !== expectedEarlyClass)) {
      throw new AcademicCalendarValidationError('Select a class in the learner’s required next grade.');
    }

    const moved = await client.query(
      `UPDATE learners SET class_id = $1, updated_at = NOW()
       WHERE id = $2 AND status = 'active' AND class_id IS NOT DISTINCT FROM $3`,
      [target.rows[0].id, record.learner_id, record.from_class_id]
    );
    if (moved.rowCount !== 1) {
      throw new AcademicCalendarValidationError('The learner could not be moved because their record changed.');
    }

    await client.query(
      `UPDATE learner_promotion_records
       SET to_class_id = $1, outcome = 'promoted',
           detail = 'Placed by school leadership after the automatic class match was ambiguous.',
           resolved_by = $2, resolved_at = NOW()
       WHERE id = $3`,
      [target.rows[0].id, actorId, record.id]
    );
    await client.query(
      `UPDATE school_academic_years
       SET promotion_needs_placement_count = GREATEST(promotion_needs_placement_count - 1, 0),
           promotion_promoted_count = promotion_promoted_count + 1,
           updated_at = NOW()
       WHERE school_year = $1 AND promotion_processed_at IS NOT NULL`,
      [record.school_year]
    );
    return {
      schoolYear: record.school_year,
      fromClassId: record.from_class_id,
      toClassId: target.rows[0].id
    };
  });
}

let schedulerTimer = null;

function startAcademicCalendarScheduler() {
  if (process.env.NODE_ENV === 'test' || schedulerTimer) return;
  const run = async () => {
    try {
      const result = await runAcademicCalendarAutomation();
      if (result.processedYears.length) {
        console.info('Academic calendar promotion completed:', result.processedYears);
      }
    } catch (error) {
      console.error('Academic calendar automation failed:', error);
    }
  };
  void refreshCurrentSchoolYear().catch(error => {
    console.error('Could not load the current academic year:', error);
  });
  void run();
  schedulerTimer = setInterval(run, 30 * 60 * 1000);
  schedulerTimer.unref();
}

module.exports = {
  AcademicCalendarValidationError,
  getCalendarPageData,
  refreshCurrentSchoolYear,
  runAcademicCalendarAutomation,
  saveLearnerPlacement,
  startAcademicCalendarScheduler,
  validateAndSaveCalendar
};
