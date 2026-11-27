import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { authenticateTestUser } from './auth-helper.js';
import { authQuery, authQueryOne } from '../../src/db/connection';
import { runAcademicCalendarAutomation } from '../../src/lib/academic-calendar';

const SCHOOL_YEAR = 2035;
const TERM_DATES = [
  { term: 1, starts_on: '2035-01-08', ends_on: '2035-03-29' },
  { term: 2, starts_on: '2035-04-22', ends_on: '2035-07-26' },
  { term: 3, starts_on: '2035-09-02', ends_on: '2035-11-21' }
];

describe('Academic calendar and learner progression', () => {
  const fixtures = { classes: [], learners: [] };
  let originalLearners = [];

  beforeAll(async () => {
    originalLearners = (await authQuery(
      `SELECT id, class_id, status FROM learners`
    )).rows;

    const token = Date.now();
    const definitions = [
      { name: `Progression Grade 1 ${token}`, grade: 1, stream: 'Blue' },
      { name: `Progression Grade 2 ${token}`, grade: 2, stream: 'Blue' },
      { name: `Progression Grade 8 ${token}`, grade: 8, stream: 'No Match' },
      { name: `Progression Grade 9 Red ${token}`, grade: 9, stream: 'Red' },
      { name: `Progression Grade 9 Blue ${token}`, grade: 9, stream: 'Blue' },
      { name: `Progression Ungraded ${token}`, grade: null, stream: null }
    ];
    for (const definition of definitions) {
      const row = await authQueryOne(
        `INSERT INTO classes (name, grade, stream) VALUES ($1, $2, $3) RETURNING id, name`,
        [definition.name, definition.grade, definition.stream]
      );
      fixtures.classes.push(row);
    }

    const learnerDefinitions = [
      { label: 'promoted', classIndex: 0 },
      { label: 'placement', classIndex: 2 },
      { label: 'graduated', classIndex: 4 },
      { label: 'ungraded', classIndex: 5 }
    ];
    for (const definition of learnerDefinitions) {
      const row = await authQueryOne(
        `INSERT INTO learners (admission_no, full_name, class_id, status)
         VALUES ($1, $2, $3, 'active') RETURNING id, admission_no`,
        [
          `PROMO-${token}-${definition.label}`,
          `Progression fixture ${definition.label}`,
          fixtures.classes[definition.classIndex].id
        ]
      );
      fixtures.learners.push({ ...row, label: definition.label });
    }
  });

  afterAll(async () => {
    await authQuery(`DELETE FROM learner_promotion_records WHERE school_year = $1`, [SCHOOL_YEAR]);
    for (const learner of fixtures.learners) {
      await authQuery(`DELETE FROM learners WHERE id = $1`, [learner.id]);
    }
    for (const learner of originalLearners) {
      await authQuery(
        `UPDATE learners SET class_id = $1, status = $2 WHERE id = $3`,
        [learner.class_id, learner.status, learner.id]
      );
    }
    await authQuery(`DELETE FROM school_academic_terms WHERE school_year = $1`, [SCHOOL_YEAR]);
    await authQuery(`DELETE FROM school_academic_years WHERE school_year = $1`, [SCHOOL_YEAR]);
    for (const klass of fixtures.classes) {
      await authQuery(`DELETE FROM classes WHERE id = $1`, [klass.id]);
    }
  });

  it('tracks terms, promotes safely, graduates Grade 9, and queues ambiguous placements', async () => {
    const teacher = await authenticateTestUser('teacher');
    expect((await teacher.get(`/academic-calendar?year=${SCHOOL_YEAR}`)).status).toBe(403);

    const headTeacher = await authenticateTestUser('headteacher');
    const saved = await headTeacher.post('/academic-calendar').type('form').send({
      school_year: String(SCHOOL_YEAR),
      auto_promote: 'on',
      term1_start: TERM_DATES[0].starts_on,
      term1_end: TERM_DATES[0].ends_on,
      term2_start: TERM_DATES[1].starts_on,
      term2_end: TERM_DATES[1].ends_on,
      term3_start: TERM_DATES[2].starts_on,
      term3_end: TERM_DATES[2].ends_on
    });
    expect(saved.status).toBe(302);

    const calendarPage = await headTeacher.get(`/academic-calendar?year=${SCHOOL_YEAR}`);
    expect(calendarPage.status).toBe(200);
    expect(calendarPage.text).toContain('Set term dates');
    expect(calendarPage.text).toContain('The next scheduled term is Term 1');
    expect(calendarPage.text).toContain('Term 1');

    const beforeEnd = await runAcademicCalendarAutomation({ today: '2035-06-15' });
    expect(beforeEnd.processedYears).toHaveLength(0);
    const inSession = await authQueryOne(
      `SELECT term, status FROM school_academic_terms
       WHERE school_year = $1 AND status = 'current'`,
      [SCHOOL_YEAR]
    );
    expect(inSession).toMatchObject({ term: 2, status: 'current' });

    const processed = await runAcademicCalendarAutomation({ today: '2035-12-01' });
    expect(processed.processedYears).toHaveLength(1);
    expect(processed.processedYears[0].promoted).toBeGreaterThan(0);
    expect(processed.processedYears[0].graduated).toBeGreaterThan(0);
    expect(processed.processedYears[0].needs_placement).toBeGreaterThan(0);

    const repeat = await runAcademicCalendarAutomation({ today: '2035-12-01' });
    expect(repeat.processedYears).toHaveLength(0);

    const placementLearner = fixtures.learners.find(learner => learner.label === 'placement');
    const placementRecord = await authQueryOne(
      `SELECT id FROM learner_promotion_records
       WHERE learner_id = $1 AND school_year = $2 AND outcome = 'needs_placement'`,
      [placementLearner.id, SCHOOL_YEAR]
    );
    expect(placementRecord).toBeTruthy();

    const targetClass = fixtures.classes.find(klass => klass.name.includes('Grade 9 Red'));
    const placed = await headTeacher.post(`/academic-calendar/placements/${placementRecord.id}`)
      .type('form').send({ class_id: targetClass.id });
    expect(placed.status).toBe(302);

    const learnerAfterPlacement = await authQueryOne(
      `SELECT class_id FROM learners WHERE id = $1`,
      [placementLearner.id]
    );
    expect(learnerAfterPlacement.class_id).toBe(targetClass.id);

    const counts = await authQueryOne(
      `SELECT promotion_needs_placement_count
       FROM school_academic_years WHERE school_year = $1`,
      [SCHOOL_YEAR]
    );
    expect(counts.promotion_needs_placement_count)
      .toBe(processed.processedYears[0].needs_placement - 1);
  });
});
