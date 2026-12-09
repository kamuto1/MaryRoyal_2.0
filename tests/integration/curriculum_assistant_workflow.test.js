import { authenticateTestUser } from './auth-helper.js';
/** Weekly lesson gating and the completion-to-records workflow. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import { authQuery, authQueryOne } from '../../src/db/connection';

const STAMP = Date.now();
const sourceHash = crypto.createHash('sha256').update(`workflow-source-${STAMP}`).digest('hex');
const schemeHash = crypto.createHash('sha256').update(`workflow-scheme-${STAMP}`).digest('hex');
let developerId;
let classId;
let subjectId;
let grade;
let subject;
let schemeId;
let sourceId;
let pendingSchemeId;
let pendingSourceId;
let pendingSubject;
let strandItemId;
let subStrandItemId;
let legacyPlanId;
const lessonIds = [];
const fixtureStrand = `Living things ${STAMP}`;
const fixtureSubStrand = `Plants and care ${STAMP}`;

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

async function insertLesson(
  lessonId, term, week, lessonNo, outcomes,
  strand = fixtureStrand, subStrand = fixtureSubStrand
) {
  lessonIds.push(lessonId);
  await authQuery(
    `INSERT INTO curriculum_lessons
     (scheme_id, lesson_id, term, year, week, lesson_no, lesson_type, strand, sub_strand,
      outcomes, key_questions, competencies, values_text, learning_experiences, resources,
      assessment, source_text)
     VALUES ($1,$2,$3,2099,$4,$5,'teaching',$7,$8,
             $6,'How do we care for plants?','Communication','Responsibility',
             'Observe and care for a plant.','Plants and water','Teacher observation',$9)`,
    [schemeId, lessonId, term, week, lessonNo, outcomes, strand, subStrand,
      `Fixture source for ${lessonId} (2024 revision)`]
  );
}

beforeAll(async () => {
  const teacher = await authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`);
  const developer = await authQueryOne(`SELECT id FROM profiles WHERE username='dev'`);
  const assignment = await authQueryOne(
    `SELECT cs.class_id, cs.subject_id, class.grade, subject.name AS subject
     FROM class_subjects cs
     JOIN classes class ON class.id=cs.class_id
     JOIN subjects subject ON subject.id=cs.subject_id
     WHERE cs.teacher_id=$1
     ORDER BY class.grade, cs.created_at
     LIMIT 1`,
    [teacher.id]
  );
  if (!assignment) throw new Error('Seeded teacher has no class-subject assignment.');
  developerId = developer.id;
  classId = assignment.class_id;
  subjectId = assignment.subject_id;
  grade = assignment.grade;
  subject = assignment.subject;
  pendingSubject = `Pending Workflow ${STAMP}`;

  sourceId = (await authQueryOne(
    `INSERT INTO curriculum_sources
      (grade, subject, pdf_path, uploaded_by, status, file_hash, term, year,
       processing_status, processing_progress, source_type, uploaded_by_role)
     VALUES ($1,$2,$3,$4,'approved',$5,1,2099,'completed',100,'school_scheme','developer')
     RETURNING id`,
    [grade, subject, `/uploads/curriculum/workflow-${STAMP}.pdf`, developerId, sourceHash]
  )).id;
  schemeId = (await authQueryOne(
    `INSERT INTO curriculum_schemes
      (source_id, grade, subject, year, title, file_name, file_hash, version, status, uploaded_by)
     VALUES ($1,$2,$3,2099,$4,'workflow.csv',$5,1,'active',$6) RETURNING id`,
    [sourceId, grade, subject, `Workflow fixture ${STAMP}`, schemeHash, developerId]
  )).id;

  await insertLesson(`G${grade}-T1-W01-L1-${STAMP}`, 1, 1, 1, 'WEEK_ONE_OUTCOME_ONE');
  await insertLesson(
    `G${grade}-T1-W01-L2-${STAMP}`, 1, 1, 2, 'WEEK_ONE_OUTCOME_TWO',
    `${fixtureStrand} second`, `${fixtureSubStrand} second`
  );
  await insertLesson(
    `G${grade}-T1-W02-L1-${STAMP}`, 1, 2, 1, 'FUTURE_WEEK_OUTCOME_MUST_STAY_HIDDEN',
    `${fixtureStrand} future`, `${fixtureSubStrand} future`
  );
  await insertLesson(
    `G${grade}-T2-W01-L1-${STAMP}`, 2, 1, 1, 'TERM_TWO_OUTCOME',
    `${fixtureStrand} term two`, `${fixtureSubStrand} term two`
  );

  strandItemId = (await authQueryOne(
    `INSERT INTO curriculum_items
      (grade, subject, item_type, item_text, approved_by, approved_at, approval_origin)
     VALUES ($1,$2,'strand',$3,$4,NOW(),'human') RETURNING id`,
    [grade, subject, fixtureStrand, developerId]
  )).id;
  subStrandItemId = (await authQueryOne(
    `INSERT INTO curriculum_items
      (grade, subject, item_type, parent_id, item_text, approved_by, approved_at, approval_origin)
     VALUES ($1,$2,'sub_strand',$3,$4,$5,NOW(),'human') RETURNING id`,
    [grade, subject, strandItemId, fixtureSubStrand, developerId]
  )).id;

  pendingSourceId = (await authQueryOne(
    `INSERT INTO curriculum_sources
      (grade, subject, pdf_path, uploaded_by, status, file_hash, term, year,
       processing_status, processing_progress, source_type, uploaded_by_role)
     VALUES ($1,$2,$3,$4,'pending',$5,1,2099,'completed',100,'school_scheme','developer')
     RETURNING id`,
    [grade, pendingSubject, `/uploads/curriculum/pending-workflow-${STAMP}.csv`, developerId,
      crypto.createHash('sha256').update(`pending-source-${STAMP}`).digest('hex')]
  )).id;
  pendingSchemeId = (await authQueryOne(
    `INSERT INTO curriculum_schemes
      (source_id, grade, subject, year, title, file_name, file_hash, version, status, uploaded_by)
     VALUES ($1,$2,$3,2099,$4,'pending-workflow.csv',$5,1,'pending_approval',$6) RETURNING id`,
    [pendingSourceId, grade, pendingSubject, `Pending workflow ${STAMP}`,
      crypto.createHash('sha256').update(`pending-scheme-${STAMP}`).digest('hex'), developerId]
  )).id;
  await authQuery(
    `INSERT INTO curriculum_lessons
     (scheme_id, lesson_id, term, year, week, lesson_no, lesson_type, strand, sub_strand,
      outcomes, key_questions, competencies, values_text, learning_experiences, resources,
      assessment, source_text)
     VALUES ($1,$2,1,2099,1,1,'teaching','Pending strand','Pending sub-strand',
             'PENDING_SCHEME_REVIEW_OUTCOME','Question','Communication','Responsibility',
             'Pending activity.','Resource','Assessment','Pending workflow source')`,
    [pendingSchemeId, `G${grade}-PENDING-T1-W01-L1-${STAMP}`]
  );
});

afterAll(async () => {
  if (legacyPlanId) await authQuery(`DELETE FROM lesson_plans WHERE id=$1`, [legacyPlanId]);
  if (subStrandItemId) await authQuery(`DELETE FROM curriculum_items WHERE id=$1`, [subStrandItemId]);
  if (strandItemId) await authQuery(`DELETE FROM curriculum_items WHERE id=$1`, [strandItemId]);
  if (schemeId) {
    await authQuery(`DELETE FROM curriculum_lesson_completions WHERE scheme_id=$1`, [schemeId]);
    await authQuery(`DELETE FROM curriculum_lessons WHERE scheme_id=$1`, [schemeId]);
    await authQuery(`DELETE FROM curriculum_schemes WHERE id=$1`, [schemeId]);
  }
  if (pendingSchemeId) {
    await authQuery(`DELETE FROM curriculum_lessons WHERE scheme_id=$1`, [pendingSchemeId]);
    await authQuery(`DELETE FROM curriculum_schemes WHERE id=$1`, [pendingSchemeId]);
  }
  if (pendingSourceId) await authQuery(`DELETE FROM curriculum_sources WHERE id=$1`, [pendingSourceId]);
  if (sourceId) await authQuery(`DELETE FROM curriculum_sources WHERE id=$1`, [sourceId]);
});

describe('Curriculum Assistant completion workflow', () => {
  it('loads strand choices from the active scheme for the selected class and subject', async () => {
    const developer = await loginAs('dev');
    const page = await developer.get(
      `/lesson-plans/create?class_id=${classId}&subject_id=${subjectId}`
    );

    expect(page.status).toBe(200);
    expect(page.text).toContain(fixtureStrand);
    expect(page.text).toContain(fixtureSubStrand);
    expect(page.text).not.toContain('Pending strand');
  });

  it('loads matching assistant lessons into older plans and prints saved edits', async () => {
    const teacher = await authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`);
    legacyPlanId = (await authQueryOne(
      `INSERT INTO lesson_plans
        (teacher_id, class_id, subject_id, sub_strand_id, plan_date, status, version, source_label)
       VALUES ($1,$2,$3,$4,CURRENT_DATE,'draft',1,'template')
       RETURNING id`,
      [teacher.id, classId, subjectId, subStrandItemId]
    )).id;

    const session = await loginAs('teacher');
    let page = await session.get(`/lesson-plans/${legacyPlanId}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('loaded from Curriculum Assistant');
    expect(page.text).toContain('WEEK_ONE_OUTCOME_ONE');
    expect(page.text).toContain('Observe and care for a plant.');
    expect(page.text).toContain('Plants and water');
    expect(page.text).toContain('Teacher observation');

    const saved = await session.post(`/lesson-plans/${legacyPlanId}/save`).type('form').send({
      objectives: 'WEEK_ONE_OUTCOME_ONE',
      activities: 'Teacher-edited learning experience.',
      resources: 'Teacher-selected resource.',
      assessment: 'Teacher-edited assessment.',
      plan_date: '2026-11-23'
    });
    expect(saved.status).toBe(302);
    const stored = await authQueryOne(`SELECT content FROM lesson_plans WHERE id=$1`, [legacyPlanId]);
    expect(stored.content.curriculumLesson.lesson_id).toBe(lessonIds[0]);

    page = await session.get(`/lesson-plans/${legacyPlanId}/print`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Teacher-edited learning experience.');
    expect(page.text).toContain('Teacher-selected resource.');
    expect(page.text).toContain('Teacher-edited assessment.');
  });

  it('lets reviewers browse all terms while teaching roles remain in the open term', async () => {
    const developer = await loginAs('dev');
    let page = await developer.get(`/curriculum/assistant?scheme=${schemeId}&term=2`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('TERM_TWO_OUTCOME');
    expect(page.text).toContain('aria-label="Term 2 completion progress"');
    expect(page.text).not.toContain('(2024 revision)');
    const subjectOptions = [...page.text.matchAll(/<option value="([^"]+)" data-grade="([^"]+)"([^>]*)>/g)];
    const subjectKeys = subjectOptions.map(([, name, optionGrade]) => `${optionGrade}|${name.toLowerCase()}`);
    expect(new Set(subjectKeys).size).toBe(subjectKeys.length);
    expect(subjectOptions.filter(([, , optionGrade]) => optionGrade !== String(grade))
      .every(([, , , attributes]) => attributes.includes('hidden'))).toBe(true);

    const teacher = await loginAs('teacher');
    page = await teacher.get(`/curriculum/assistant?scheme=${schemeId}&term=2`);
    expect(page.status).toBe(200);
    expect(page.text).not.toContain('TERM_TWO_OUTCOME');
    expect(page.text).toContain('Term 2 is not open yet');
  });

  it('shows pending schemes to curriculum reviewers but not to teachers', async () => {
    const developer = await loginAs('dev');
    let page = await developer.get(`/curriculum/assistant?scheme=${pendingSchemeId}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('PENDING_SCHEME_REVIEW_OUTCOME');
    expect(page.text).toContain('Pending approval · hidden from teaching staff');
    expect(page.text).toContain(`/curriculum/${pendingSourceId}/review`);
    expect(page.text).not.toContain('Approve curriculum');

    const teacher = await loginAs('teacher');
    page = await teacher.get(`/curriculum/assistant?scheme=${pendingSchemeId}`);
    expect(page.status).toBe(200);
    expect(page.text).not.toContain('PENDING_SCHEME_REVIEW_OUTCOME');
  });

  it('hides future lesson details until every lesson in the current week is complete', async () => {
    const teacher = await loginAs('teacher');
    const assistantUrl = `/curriculum/assistant?scheme=${schemeId}`;

    let page = await teacher.get(assistantUrl);
    expect(page.status).toBe(200);
    expect(page.text).toContain('WEEK_ONE_OUTCOME_ONE');
    expect(page.text).not.toContain('WEEK_ONE_OUTCOME_TWO');
    expect(page.text).toContain('Week 2');
    expect(page.text).toContain('Locked');
    expect(page.text).not.toContain('FUTURE_WEEK_OUTCOME_MUST_STAY_HIDDEN');

    const early = await teacher.post(`/curriculum/assistant/${schemeId}/lessons/${lessonIds[2]}/complete`);
    expect(early.status).toBe(403);

    const firstComplete = await teacher.post(`/curriculum/assistant/${schemeId}/lessons/${lessonIds[0]}/complete`);
    expect(firstComplete.status).toBe(302);
    page = await teacher.get(firstComplete.headers.location);
    expect(page.text).toContain('WEEK_ONE_OUTCOME_TWO');
    expect(page.text).not.toContain('FUTURE_WEEK_OUTCOME_MUST_STAY_HIDDEN');

    const secondComplete = await teacher.post(`/curriculum/assistant/${schemeId}/lessons/${lessonIds[1]}/complete`);
    expect(secondComplete.status).toBe(302);
    page = await teacher.get(secondComplete.headers.location);
    expect(page.text).toContain('FUTURE_WEEK_OUTCOME_MUST_STAY_HIDDEN');
    expect(page.text).toContain('Week 2 is open');
  });

  it('adds completed lessons to downloadable lesson plans and Records of Work', async () => {
    const teacher = await loginAs('teacher');
    const completion = await authQueryOne(
      `SELECT 1 AS completed FROM curriculum_lesson_completions WHERE scheme_id=$1 AND lesson_id=$2 AND user_id=(SELECT id FROM profiles WHERE username='teacher')`,
      [schemeId, lessonIds[0]]
    );
    if (!completion) expect((await teacher.post(`/curriculum/assistant/${schemeId}/lessons/${lessonIds[0]}/complete`)).status).toBe(302);
    const lessonList = await teacher.get('/lesson-plans');
    expect(lessonList.status).toBe(200);
    expect(lessonList.text).toContain(lessonIds[0]);
    const download = await teacher.get(`/lesson-plans/curriculum/${schemeId}/${lessonIds[0]}/download.docx`);
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toMatch(/wordprocessingml\.document/);
    expect(Number(download.headers['content-length'])).toBeGreaterThan(0);

    const records = await teacher.get(`/lesson-plans/records?class_id=${classId}&subject_id=${subjectId}`);
    expect(records.status).toBe(200);
    expect(records.text).toContain('Curriculum Assistant');
    expect(records.text).toContain(lessonIds[0]);
    expect(records.text).toContain('WEEK_ONE_OUTCOME_ONE');
  });

  it('lets the Director approve a pending CSV scheme without a request body', async () => {
    const director = await loginAs('director');
    const approval = await director.post(`/curriculum/${pendingSourceId}/approve-source`);

    expect(approval.status, approval.text).toBe(302);
    expect(approval.headers.location).toContain('curriculum%20approved');

    const source = await authQueryOne(
      `SELECT status, approved_by FROM curriculum_sources WHERE id=$1`,
      [pendingSourceId]
    );
    const scheme = await authQueryOne(
      `SELECT status FROM curriculum_schemes WHERE id=$1`,
      [pendingSchemeId]
    );
    expect(source.status).toBe('approved');
    expect(source.approved_by).toBe((await authQueryOne(
      `SELECT id FROM profiles WHERE username='director'`
    )).id);
    expect(scheme.status).toBe('active');
  });
});
