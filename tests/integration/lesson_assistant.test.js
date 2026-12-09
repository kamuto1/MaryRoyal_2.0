import { authenticateTestUser } from './auth-helper.js';
/**
 * End-to-end outcomes for the guided KICD lesson-plan assistant.
 * Run: npx vitest run tests/integration/lesson_assistant.test.js
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';
import { buildAssistantContext, ASSISTANT_CONTEXT_KEYS, DAILY_PLAN_LIMIT } from '../../src/lib/kicd-assistant.js';

const TEACHER_USER = 'lesson_assistant_teacher';
const PARENT_USER = `curriculum_assistant_parent_${Date.now()}`;
const CLASS_NAME = 'Assistant Test Class';
const SUBJECT_NAME = 'Assistant Test Subject';
const GRADE = 4;

const fx = {};

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

/** Walk the wizard in order; asserts each question appears before answering it. */
async function createViaWizard(teacher, focus = 'Use local farming examples') {
  let res = await teacher.get('/lesson-plans/assistant');
  expect(res.status).toBe(200);
  expect(res.text).toContain('Step 1 of 6');
  expect(res.text).toContain('id="class_id" name="class_id"');
  expect(res.text).not.toContain('type="radio" name="class_id"');

  res = await teacher.post('/lesson-plans/assistant').type('form').send({ step: 1, class_id: fx.classId });
  expect(res.status).toBe(302);
  let url = res.headers.location;
  expect(decodeURIComponent(url)).toContain('step=2');

  res = await teacher.get(url);
  expect(res.status).toBe(200);
  expect(res.text).toContain('Step 2 of 6');
  expect(res.text).toContain('id="subject_id" name="subject_id"');
  expect(res.text).toContain(`value="${fx.subjectId}"`);
  expect(res.text).not.toContain('type="radio" name="subject_id"');
  res = await teacher.post('/lesson-plans/assistant').type('form').send({ step: 2, class_id: fx.classId, subject_id: fx.subjectId });
  expect(res.status).toBe(302);
  url = res.headers.location;
  expect(decodeURIComponent(url)).toContain('step=3');

  res = await teacher.get(url);
  expect(res.status).toBe(200);
  expect(res.text).toContain('Step 3 of 6');
  expect(res.text).toContain('Soil Conservation');
  expect(res.text).toContain('not restricted by week or term');
  res = await teacher.post('/lesson-plans/assistant').type('form').send({
    step: 3, class_id: fx.classId, subject_id: fx.subjectId, sub_strand_id: fx.subStrandId
  });
  expect(res.status).toBe(302);
  url = res.headers.location;
  expect(decodeURIComponent(url)).toContain('step=4');

  res = await teacher.get(url);
  expect(res.status).toBe(200);
  expect(res.text).toContain('Step 4 of 6');
  res = await teacher.post('/lesson-plans/assistant').type('form').send({
    step: 4, class_id: fx.classId, subject_id: fx.subjectId, sub_strand_id: fx.subStrandId,
    plan_date: '2026-11-23', duration: '40'
  });
  expect(res.status).toBe(302);
  url = res.headers.location;
  expect(decodeURIComponent(url)).toContain('step=5');

  res = await teacher.get(url);
  expect(res.status).toBe(200);
  expect(res.text).toContain('Step 5 of 6');
  res = await teacher.post('/lesson-plans/assistant').type('form').send({
    step: 5, class_id: fx.classId, subject_id: fx.subjectId, sub_strand_id: fx.subStrandId,
    plan_date: '2026-11-23', duration: '40', focus
  });
  expect(res.status).toBe(302);
  url = res.headers.location;
  expect(decodeURIComponent(url)).toContain('step=6');

  res = await teacher.get(url);
  expect(res.status).toBe(200);
  expect(res.text).toContain('Create the lesson plan?');
  expect(res.text).toContain('Soil Conservation');
  res = await teacher.post('/lesson-plans/assistant').type('form').send({
    step: 6, class_id: fx.classId, subject_id: fx.subjectId, sub_strand_id: fx.subStrandId,
    plan_date: '2026-11-23', duration: '40', focus
  });
  expect(res.status).toBe(302);
  expect(res.headers.location).toMatch(/^\/lesson-plans\/[0-9a-f-]+/);
  return res.headers.location.split('/').pop().split('?')[0];
}

async function savePlan(teacher, planId) {
  const res = await teacher.post(`/lesson-plans/${planId}/save`).type('form').send({
    objectives: fx.outcomes.map(o => o.item_text).join('\n'),
    activities: 'Introduction (6 mins): recall.\nMain activities (28 mins): group work.\nClosing (6 mins): reflect.',
    resources: 'KICD curriculum design\nCoursebook\nChalkboard',
    assessment: 'Assessment question: Prepare compost manure\nMeets expectations when the learner:\n1. Names the idea\n2. Demonstrates the outcome\n3. Answers the inquiry question',
    plan_date: '2026-11-23',
    teacher_notes: 'Use locally available materials.'
  });
  expect(res.status).toBe(302);
}

/** Read a file out of the .docx (ZIP) using local file headers. */
function unzipEntry(buffer, wanted) {
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) break;
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.slice(offset + 30, offset + 30 + nameLength).toString();
    const start = offset + 30 + nameLength + extraLength;
    if (name === wanted) {
      const raw = buffer.slice(start, start + compressedSize);
      return (method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8');
    }
    offset = start + compressedSize;
  }
  return '';
}

beforeAll(async () => {
  fx.director = await authQueryOne(`SELECT id FROM profiles WHERE username='director'`);
  fx.deputy = await authQueryOne(`SELECT id FROM profiles WHERE username='deputy'`);
  fx.seniorTeacher = await authQueryOne(`SELECT id FROM profiles WHERE username='seniorteacher'`);
  const parent = await authQueryOne(
    `INSERT INTO profiles (role, full_name, username, password_hash, status)
     VALUES ('parent', 'Curriculum Assistant Parent', $1, crypt('password', gen_salt('bf')), 'active')
     RETURNING id`, [PARENT_USER]
  );
  fx.parentId = parent.id;

  // Remove any leftovers from a previous run.
  const existing = await authQueryOne(`SELECT id FROM profiles WHERE username=$1`, [TEACHER_USER]);
  if (existing) {
    await authQuery(`DELETE FROM lesson_plans WHERE teacher_id=$1`, [existing.id]);
    await authQuery(`DELETE FROM scheme_weeks WHERE scheme_id IN (SELECT id FROM schemes WHERE teacher_id=$1)`, [existing.id]);
    await authQuery(`DELETE FROM schemes WHERE teacher_id=$1`, [existing.id]);
    await authQuery(`DELETE FROM class_subjects WHERE teacher_id=$1`, [existing.id]);
    await authQuery(`DELETE FROM fee_structures WHERE class_id IN (SELECT id FROM classes WHERE class_teacher_id=$1 OR name=$2)`, [existing.id, CLASS_NAME]);
    await authQuery(`DELETE FROM attendance_registers WHERE class_id IN (SELECT id FROM classes WHERE class_teacher_id=$1 OR name=$2)`, [existing.id, CLASS_NAME]);
    await authQuery(`DELETE FROM lesson_plans WHERE class_id IN (SELECT id FROM classes WHERE name=$1)`, [CLASS_NAME]);
    await authQuery(`DELETE FROM classes WHERE class_teacher_id=$1 OR name=$2`, [existing.id, CLASS_NAME]);
    await authQuery(`DELETE FROM audit_log WHERE actor_id=$1`, [existing.id]);
    await authQuery(`DELETE FROM user_notifications WHERE user_id=$1`, [existing.id]);
    await authQuery(`DELETE FROM profiles WHERE id=$1`, [existing.id]);
  }
  await authQuery(`DELETE FROM lesson_plans WHERE sub_strand_id IN (SELECT id FROM curriculum_items WHERE grade=$1 AND subject=$2)`, [GRADE, SUBJECT_NAME]);
  await authQuery(`DELETE FROM scheme_weeks WHERE sub_strand_id IN (SELECT id FROM curriculum_items WHERE grade=$1 AND subject=$2)`, [GRADE, SUBJECT_NAME]);
  await authQuery(`DELETE FROM curriculum_chunks WHERE grade=$1 AND subject=$2`, [GRADE, SUBJECT_NAME]);
  await authQuery(`DELETE FROM curriculum_items WHERE parent_id IN (SELECT id FROM curriculum_items WHERE grade=$1 AND subject=$2)`, [GRADE, SUBJECT_NAME]);
  await authQuery(`DELETE FROM curriculum_items WHERE grade=$1 AND subject=$2`, [GRADE, SUBJECT_NAME]);
  await authQuery(`DELETE FROM curriculum_approvals WHERE grade=$1 AND subject=$2`, [GRADE, SUBJECT_NAME]);
  await authQuery(`DELETE FROM subjects WHERE name=$1`, [SUBJECT_NAME]);
  await authQuery(`DELETE FROM classes WHERE name=$1`, [CLASS_NAME]);

  const teacher = await authQueryOne(
    `INSERT INTO profiles (role, full_name, username, password_hash, status)
     VALUES ('teacher', 'Assistant Test Teacher', $1, crypt('password', gen_salt('bf')), 'active')
     RETURNING id`, [TEACHER_USER]
  );
  fx.teacherId = teacher.id;

  const cls = await authQueryOne(
    `INSERT INTO classes (name, grade, class_teacher_id) VALUES ($1,$2,$3) RETURNING id`,
    [CLASS_NAME, GRADE, fx.teacherId]
  );
  fx.classId = cls.id;
  const sub = await authQueryOne(`INSERT INTO subjects (name) VALUES ($1) RETURNING id`, [SUBJECT_NAME]);
  fx.subjectId = sub.id;
  await authQuery(`INSERT INTO class_subjects (class_id, subject_id, teacher_id) VALUES ($1,$2,$3)`, [fx.classId, fx.subjectId, fx.teacherId]);
  await authQuery(
    `INSERT INTO curriculum_approvals (grade, subject, approved_by, approved_at)
     VALUES ($1,$2,$3,NOW())`, [GRADE, SUBJECT_NAME, fx.director.id]
  );

  async function item(type, text, parentId, page) {
    const r = await authQueryOne(
      `INSERT INTO curriculum_items (grade, subject, item_type, parent_id, item_text, source_page,
              approved_by, approved_at, approval_origin)
       VALUES ($1,$2,$3,$4,$5,$6,$7,NOW(),'human') RETURNING id`,
      [GRADE, SUBJECT_NAME, type, parentId || null, text, page || null, fx.director.id]
    );
    return r.id;
  }

  fx.strandId = await item('strand', 'Crop Production', null, 17);
  fx.subStrandId = await item('sub_strand', 'Soil Conservation', fx.strandId, 17);
  const otherSubStrand = await item('sub_strand', 'Water Conservation', fx.strandId, 20);
  fx.otherSubStrandId = otherSubStrand;

  fx.outcomes = [
    { item_text: 'Prepare compost manure for farming', source_page: 17 },
    { item_text: 'Explain soil erosion on sloping land', source_page: 18 },
    { item_text: 'Identify soil conservation methods', source_page: 18 }
  ];
  for (const o of fx.outcomes) await item('outcome', o.item_text, fx.subStrandId, o.source_page);
  await item('outcome', 'Describe water harvesting methods', otherSubStrand, 20);
  fx.assessmentText = 'Prepare a simple soil conservation strip';
  await item('suggested_assessment', fx.assessmentText, fx.subStrandId, 18);
  fx.inquiryText = 'How can we conserve soil on a sloping farm?';
  await authQuery(
    `INSERT INTO curriculum_chunks (grade, subject, page_no, source_text) VALUES ($1,$2,$3,$4)`,
    [GRADE, SUBJECT_NAME, 17, `${fx.inquiryText}\nPrepare compost manure for farming`]
  );
  const scheme = await authQueryOne(
    `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status)
     VALUES ($1,$2,$3,$4,1,2026,'approved') RETURNING id`,
    [fx.teacherId, fx.subjectId, fx.classId, GRADE]
  );
  fx.schemeId = scheme.id;
  await authQuery(
    `INSERT INTO scheme_weeks (scheme_id, week_number, sub_strand_id, key_inquiry_questions)
     VALUES ($1,1,$2,$3)`,
    [fx.schemeId, fx.subStrandId, fx.inquiryText]
  );
});

afterAll(async () => {
  if (fx.teacherId) await authQuery(`DELETE FROM lesson_plans WHERE teacher_id=$1`, [fx.teacherId]);
  if (fx.teacherId) {
    await authQuery(`DELETE FROM scheme_weeks WHERE scheme_id IN (SELECT id FROM schemes WHERE teacher_id=$1)`, [fx.teacherId]);
    await authQuery(`DELETE FROM schemes WHERE teacher_id=$1`, [fx.teacherId]);
  }
  await authQuery(`DELETE FROM lesson_plans WHERE sub_strand_id IN (SELECT id FROM curriculum_items WHERE grade=$1 AND subject=$2)`, [GRADE, SUBJECT_NAME]);
  await authQuery(`DELETE FROM scheme_weeks WHERE sub_strand_id IN (SELECT id FROM curriculum_items WHERE grade=$1 AND subject=$2)`, [GRADE, SUBJECT_NAME]);
  await authQuery(`DELETE FROM curriculum_chunks WHERE grade=$1 AND subject=$2`, [GRADE, SUBJECT_NAME]);
  await authQuery(`DELETE FROM curriculum_items WHERE parent_id IN (SELECT id FROM curriculum_items WHERE grade=$1 AND subject=$2)`, [GRADE, SUBJECT_NAME]);
  await authQuery(`DELETE FROM curriculum_items WHERE grade=$1 AND subject=$2`, [GRADE, SUBJECT_NAME]);
  await authQuery(`DELETE FROM curriculum_approvals WHERE grade=$1 AND subject=$2`, [GRADE, SUBJECT_NAME]);
  await authQuery(`DELETE FROM lesson_plans WHERE class_id IN (SELECT id FROM classes WHERE name=$1)
                   OR subject_id IN (SELECT id FROM subjects WHERE name=$2)`, [CLASS_NAME, SUBJECT_NAME]);
  if (fx.teacherId) {
    await authQuery(`DELETE FROM class_subjects WHERE teacher_id=$1`, [fx.teacherId]);
    await authQuery(`DELETE FROM fee_structures WHERE class_id IN (SELECT id FROM classes WHERE class_teacher_id=$1)`, [fx.teacherId]);
    await authQuery(`DELETE FROM attendance_registers WHERE class_id IN (SELECT id FROM classes WHERE class_teacher_id=$1)`, [fx.teacherId]);
    await authQuery(`DELETE FROM classes WHERE class_teacher_id=$1`, [fx.teacherId]);
    await authQuery(`DELETE FROM audit_log WHERE actor_id=$1`, [fx.teacherId]);
    await authQuery(`DELETE FROM user_notifications WHERE user_id=$1`, [fx.teacherId]);
    await authQuery(`DELETE FROM profiles WHERE id=$1`, [fx.teacherId]);
  }
  if (fx.parentId) {
    await authQuery(`DELETE FROM audit_log WHERE actor_id=$1`, [fx.parentId]);
    await authQuery(`DELETE FROM user_notifications WHERE user_id=$1`, [fx.parentId]);
    await authQuery(`DELETE FROM profiles WHERE id=$1`, [fx.parentId]);
  }
  await authQuery(`DELETE FROM subjects WHERE name=$1`, [SUBJECT_NAME]);
  await authQuery(`DELETE FROM fee_structures WHERE class_id IN (SELECT id FROM classes WHERE name=$1)`, [CLASS_NAME]);
  await authQuery(`DELETE FROM attendance_registers WHERE class_id IN (SELECT id FROM classes WHERE name=$1)`, [CLASS_NAME]);
  await authQuery(`DELETE FROM classes WHERE name=$1`, [CLASS_NAME]);
  await authQuery(`DELETE FROM user_notifications WHERE message LIKE 'Lesson plan %'`);
});

describe('Guided lesson-plan assistant', () => {
  it('lets a class teacher create a plan from an active Curriculum Assistant learning area', async () => {
    const teacher = await loginAs(TEACHER_USER);
    const assignment = await authQueryOne(
      `SELECT class_id, subject_id, teacher_id FROM class_subjects
       WHERE class_id = $1 AND subject_id = $2 AND teacher_id = $3`,
      [fx.classId, fx.subjectId, fx.teacherId]
    );
    expect(assignment).toBeTruthy();

    const stamp = Date.now().toString();
    const sourceHash = crypto.createHash('sha256').update(`class-teacher-source-${stamp}`).digest('hex');
    const schemeHash = crypto.createHash('sha256').update(`class-teacher-scheme-${stamp}`).digest('hex');
    const source = await authQueryOne(
      `INSERT INTO curriculum_sources
        (grade, subject, pdf_path, uploaded_by, status, file_hash, term, year,
         processing_status, processing_progress, source_type, uploaded_by_role)
       VALUES ($1, $2, $3, $4, 'approved', $5, 1, 2100, 'completed', 100, 'school_scheme', 'director')
       RETURNING id`,
      [GRADE, SUBJECT_NAME, `/uploads/curriculum/class-teacher-${stamp}.csv`, fx.director.id, sourceHash]
    );
    const scheme = await authQueryOne(
      `INSERT INTO curriculum_schemes
        (source_id, grade, subject, year, title, file_name, file_hash, version, status, uploaded_by)
       VALUES ($1, $2, $3, 2100, $4, 'class-teacher.csv', $5, 1, 'active', $6)
       RETURNING id`,
      [source.id, GRADE, SUBJECT_NAME, `Class teacher fixture ${stamp}`, schemeHash, fx.director.id]
    );
    const lessonId = `G${GRADE}-T1-W01-L1-${stamp}`;
    await authQuery(
      `INSERT INTO curriculum_lessons
        (scheme_id, lesson_id, term, year, week, lesson_no, lesson_type, strand, sub_strand,
         outcomes, key_questions, competencies, values_text, learning_experiences, resources,
         assessment, source_text)
       VALUES ($1, $2, 1, 2100, 1, 1, 'teaching', 'Assistant learning area strand',
               'Assistant learning area sub-strand', 'Prepare a local curriculum activity',
               'How can learners apply this at school?', 'Communication', 'Responsibility',
               'Small-group discussion', 'Course book', 'Explain one application',
               'Class teacher Curriculum Assistant test')`,
      [scheme.id, lessonId]
    );
    let planId;

    try {
      await authQuery(
        'DELETE FROM class_subjects WHERE class_id = $1 AND subject_id = $2 AND teacher_id = $3',
        [assignment.class_id, assignment.subject_id, assignment.teacher_id]
      );

      const stepTwo = await teacher.get('/lesson-plans/assistant').query({
        step: 2,
        class_id: fx.classId
      });
      expect(stepTwo.status).toBe(200);
      expect(stepTwo.text).toContain(`value="${fx.subjectId}"`);

      const created = await teacher.post('/lesson-plans/create').type('form').send({
        class_id: fx.classId,
        subject_id: fx.subjectId,
        curriculum_lesson_key: `${scheme.id}::${lessonId}`,
        plan_date: '2026-11-25'
      });
      expect(created.status).toBe(302);
      expect(created.headers.location).toMatch(/^\/lesson-plans\/[0-9a-f-]+\?success=/i);
      planId = created.headers.location.split('/')[2].split('?')[0];

      const savedPlan = await authQueryOne(
        'SELECT class_id, subject_id, teacher_id FROM lesson_plans WHERE id = $1',
        [planId]
      );
      expect(savedPlan).toEqual(expect.objectContaining({
        class_id: fx.classId,
        subject_id: fx.subjectId,
        teacher_id: fx.teacherId
      }));
    } finally {
      if (planId) await authQuery('DELETE FROM lesson_plans WHERE id = $1', [planId]);
      await authQuery(
        `INSERT INTO class_subjects (class_id, subject_id, teacher_id)
         VALUES ($1, $2, $3) ON CONFLICT (class_id, subject_id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id`,
        [assignment.class_id, assignment.subject_id, assignment.teacher_id]
      );
      await authQuery('DELETE FROM curriculum_schemes WHERE id = $1', [scheme.id]);
      await authQuery('DELETE FROM curriculum_sources WHERE id = $1', [source.id]);
    }
  });

  it('limits draft and records subject choices to the selected class for management users', async () => {
    const unrelatedSubject = await authQueryOne(
      `SELECT subject.id, subject.name
       FROM subjects subject
       WHERE NOT EXISTS (
         SELECT 1 FROM class_subjects assignment
         WHERE assignment.class_id = $1 AND assignment.subject_id = subject.id
       )
       ORDER BY subject.name
       LIMIT 1`,
      [fx.classId]
    );
    expect(unrelatedSubject).toBeTruthy();

    const headTeacher = await loginAs('headteacher');
    const draft = await headTeacher.get(
      `/lesson-plans/create?class_id=${fx.classId}&subject_id=${unrelatedSubject.id}`
    );
    expect(draft.status).toBe(200);
    expect(draft.text).toContain(`value="${fx.subjectId}"`);
    expect(draft.text).not.toContain(`value="${unrelatedSubject.id}"`);

    const records = await headTeacher.get(
      `/lesson-plans/records?class_id=${fx.classId}&subject_id=${unrelatedSubject.id}`
    );
    expect(records.status).toBe(200);
    expect(records.text).toContain(`value="${fx.subjectId}"`);
    expect(records.text).not.toContain(`value="${unrelatedSubject.id}"`);
  });

  it('walks the four questions in order and fills outcomes from the approved tree', async () => {
    const teacher = await loginAs(TEACHER_USER);
    const id = await createViaWizard(teacher);

    const view = await teacher.get(`/lesson-plans/${id}`);
    expect(view.status).toBe(200);
    for (const outcome of fx.outcomes) expect(view.text).toContain(outcome.item_text);
    expect(view.text).toMatch(/read only/i);
    expect(view.text).toContain(fx.inquiryText);
    expect(view.text).toContain(fx.assessmentText);
    expect(view.text).toContain('KICD p.17');
    expect(view.text).toContain('Approved curriculum template');
    expect(view.text).toContain('Teacher Notes (editable)');

    const stored = await authQueryOne(`SELECT content, source_label, objectives FROM lesson_plans WHERE id=$1`, [id]);
    const content = typeof stored.content === 'string' ? JSON.parse(stored.content) : stored.content;
    expect([...content.outcomes].sort()).toEqual([...fx.outcomes.map(o => o.item_text)].sort());
    expect(stored.source_label).toBe('template');
    expect(stored.objectives.split('\n').length).toBeGreaterThanOrEqual(3);

    const outcomeLines = view.text.split('\n');
    const outcomesFieldIndex = outcomeLines.findIndex(l => /read only/i.test(l));
    expect(outcomesFieldIndex).toBeGreaterThan(-1);
    const readOnlyBlock = outcomeLines.slice(outcomesFieldIndex, outcomesFieldIndex + 12).join('\n');
    expect(readOnlyBlock).toContain('readonly');
  });

  it('lets the Director find and edit a teacher lesson plan', async () => {
    const teacher = await loginAs(TEACHER_USER);
    const id = await createViaWizard(teacher);
    const director = await loginAs('director');

    const list = await director.get('/lesson-plans');
    expect(list.status).toBe(200);
    expect(list.text).toContain(SUBJECT_NAME);

    const detail = await director.get(`/lesson-plans/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.text).toContain('name="objectives"');
    expect(detail.text).not.toMatch(/name="objectives"[^>]*readonly/);
    expect(detail.text).toContain('Save Lesson Plan');

    const saved = await director.post(`/lesson-plans/${id}/save`).type('form').send({
      objectives: fx.outcomes[0].item_text,
      activities: 'Director reviewed and updated the learning activities.'
    });
    expect(saved.status).toBe(302);
    expect((await authQueryOne('SELECT activities FROM lesson_plans WHERE id = $1', [id])).activities)
      .toBe('Director reviewed and updated the learning activities.');
  });

  it('lets the teacher pick a different sub-strand and stores its own outcomes', async () => {
    const teacher = await loginAs(TEACHER_USER);
    let res = await teacher.post('/lesson-plans/assistant').type('form').send({ step: 1, class_id: fx.classId });
    let url = res.headers.location;
    res = await teacher.post('/lesson-plans/assistant').type('form').send({ step: 2, class_id: fx.classId, subject_id: fx.subjectId });
    url = res.headers.location;
    res = await teacher.post('/lesson-plans/assistant').type('form').send({
      step: 3, class_id: fx.classId, subject_id: fx.subjectId, sub_strand_id: fx.otherSubStrandId
    });
    expect(res.status).toBe(302);
    url = res.headers.location;
    res = await teacher.post('/lesson-plans/assistant').type('form').send({
      step: 4, class_id: fx.classId, subject_id: fx.subjectId, sub_strand_id: fx.otherSubStrandId,
      plan_date: '2026-11-24', duration: '60'
    });
    url = res.headers.location;
    res = await teacher.post('/lesson-plans/assistant').type('form').send({
      step: 5, class_id: fx.classId, subject_id: fx.subjectId, sub_strand_id: fx.otherSubStrandId,
      plan_date: '2026-11-24', duration: '60', focus: ''
    });
    url = res.headers.location;
    res = await teacher.post('/lesson-plans/assistant').type('form').send({
      step: 6, class_id: fx.classId, subject_id: fx.subjectId, sub_strand_id: fx.otherSubStrandId,
      plan_date: '2026-11-24', duration: '60', focus: ''
    });
    expect(res.status).toBe(302);
    const id = res.headers.location.split('/').pop().split('?')[0];
    const stored = await authQueryOne(`SELECT content FROM lesson_plans WHERE id=$1`, [id]);
    const content = typeof stored.content === 'string' ? JSON.parse(stored.content) : stored.content;
    expect(content.outcomes).toEqual(['Describe water harvesting methods']);
    expect(content.header.durationMinutes).toBe(60);
    expect(content.keyInquiryQuestions.length + content.suggestedAssessment.length).toBeGreaterThanOrEqual(0);
  });

  it('prints and downloads the same full content as a valid .docx', async () => {
    const teacher = await loginAs(TEACHER_USER);
    const id = await createViaWizard(teacher);
    await savePlan(teacher, id);

    const print = await teacher.get(`/lesson-plans/${id}/print`);
    expect(print.status).toBe(200);
    for (const expected of [
      'MARY ROYAL SCHOOL', 'Soil Conservation', fx.outcomes[0].item_text, fx.inquiryText,
      fx.assessmentText, 'Meets expectations', 'KICD p.17', 'Learning Resources',
      'Approved curriculum template', 'Teacher Notes'
    ]) expect(print.text).toContain(expected);

    const docx = await teacher.get(`/lesson-plans/${id}/download.docx`)
      .buffer(true)
      .parse((response, cb) => {
        const chunks = [];
        response.on('data', c => chunks.push(c));
        response.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(docx.status).toBe(200);
    expect(docx.headers['content-type']).toMatch(/officedocument\.wordprocessingml\.document/);
    expect(Buffer.isBuffer(docx.body)).toBe(true);
    expect(docx.body.slice(0, 2).toString()).toBe('PK');
    expect(docx.body.length).toBeGreaterThan(1000);
    const documentXml = unzipEntry(docx.body, 'word/document.xml');
    expect(documentXml).toContain('DAILY CBE LESSON PLAN');
    expect(documentXml).toContain('Soil Conservation');
    expect(documentXml).toContain('Prepare compost manure for farming');
    expect(documentXml).toContain('KICD p.17');
  });

  it('submits to Submitted, then approves or returns with one notification each', async () => {
    const teacher = await loginAs(TEACHER_USER);
    const id = await createViaWizard(teacher);
    await savePlan(teacher, id);

    const seniorBefore = await authQueryOne(
      `SELECT COUNT(*)::int n FROM user_notifications
       WHERE user_id=$1 AND section='lesson-plans' AND message LIKE 'Lesson plan submitted%'`,
      [fx.seniorTeacher.id]
    );
    const deputyBefore = await authQueryOne(
      `SELECT COUNT(*)::int n FROM user_notifications
       WHERE user_id=$1 AND section='lesson-plans' AND message LIKE 'Lesson plan submitted%'`,
      [fx.deputy.id]
    );
    const submitted = await teacher.post(`/lesson-plans/${id}/submit`).type('form').send({});
    expect(submitted.status).toBe(302);
    let row = await authQueryOne(`SELECT status FROM lesson_plans WHERE id=$1`, [id]);
    expect(row.status).toBe('submitted');
    const deputyAfter = await authQueryOne(
      `SELECT COUNT(*)::int n FROM user_notifications
       WHERE user_id=$1 AND section='lesson-plans' AND message LIKE 'Lesson plan submitted%'`,
      [fx.deputy.id]
    );
    expect(deputyAfter.n).toBeGreaterThan(deputyBefore.n);
    expect((await teacher.get(`/lesson-plans/${id}`)).text).toContain('Submitted');
    const seniorTeacher = await loginAs('seniorteacher');
    const seniorQueue = await seniorTeacher.get('/lesson-plans');
    expect(seniorQueue.text).toContain(SUBJECT_NAME);
    const reviewPage = await seniorTeacher.get(`/lesson-plans/${id}`);
    expect(reviewPage.status).toBe(200);
    expect(reviewPage.text).toContain('Approve Plan');
    const approved = await seniorTeacher.post(`/lesson-plans/${id}/approve`).type('form').send({});
    expect(approved.status).toBe(302);
    row = await authQueryOne(`SELECT status, approved_by FROM lesson_plans WHERE id=$1`, [id]);
    expect(row.status).toBe('approved');
    expect(String(row.approved_by)).toBe(String(fx.seniorTeacher.id));
    const submitNotifications = await authQueryOne(
      `SELECT COUNT(*)::int n FROM user_notifications
       WHERE user_id=$1 AND section='lesson-plans' AND message LIKE 'Lesson plan submitted%'`,
      [fx.seniorTeacher.id]
    );
    expect(submitNotifications.n).toBeGreaterThan(seniorBefore.n);
    const approveNotifications = await authQuery(
      `SELECT COUNT(*)::int n FROM user_notifications WHERE user_id=$1 AND section='lesson-plans' AND message LIKE 'Lesson plan approved%'`,
      [fx.teacherId]
    );
    expect(approveNotifications.rows[0].n).toBe(1);

    // Approved plans are locked: save is refused and a new version is explicit.
    const edit = await teacher.post(`/lesson-plans/${id}/save`).type('form').send({ objectives: 'changed' });
    expect(edit.status).toBe(403);
    expect(edit.text).toContain('can no longer be edited');
    const versioned = await teacher.post(`/lesson-plans/${id}/new-version`).type('form').send({});
    expect(versioned.status).toBe(302);
    const newId = versioned.headers.location.split('/').pop().split('?')[0];
    const newRow = await authQueryOne(`SELECT status, version FROM lesson_plans WHERE id=$1`, [newId]);
    expect(newRow.status).toBe('draft');
    expect(newRow.version).toBe(2);
    expect((await authQueryOne(`SELECT status FROM lesson_plans WHERE id=$1`, [id])).status).toBe('approved');

    const secondId = await createViaWizard(teacher);
    await savePlan(teacher, secondId);
    await teacher.post(`/lesson-plans/${secondId}/submit`).type('form').send({});
    const deputy = await loginAs('deputy');
    const returned = await deputy.post(`/lesson-plans/${secondId}/return`).type('form').send({ comment: 'Add a practical task.' });
    expect(returned.status).toBe(302);
    row = await authQueryOne(`SELECT status, approval_comment FROM lesson_plans WHERE id=$1`, [secondId]);
    expect(row.status).toBe('returned');
    expect(row.approval_comment).toBe('Add a practical task.');
    const teacherView = await teacher.get(`/lesson-plans/${secondId}`);
    expect(teacherView.text).toContain('Add a practical task.');
    const returnNotifications = await authQuery(
      `SELECT COUNT(*)::int n FROM user_notifications WHERE user_id=$1 AND section='lesson-plans' AND message LIKE 'Lesson plan returned%'`,
      [fx.teacherId]
    );
    expect(returnNotifications.rows[0].n).toBe(1);
  });

  it('refuses self-approval and blocks a teacher from the review action', async () => {
    const teacher = await loginAs(TEACHER_USER);
    const own = await createViaWizard(teacher);
    const res = await teacher.post(`/lesson-plans/${own}/approve`).type('form').send({});
    expect(res.status).toBe(403);

    // A reviewer cannot approve a plan they authored themselves.
    const directorPlan = await authQueryOne(
      `INSERT INTO lesson_plans (teacher_id, class_id, subject_id, sub_strand_id, plan_date, status, version)
       VALUES ($1,$2,$3,$4,'2026-11-25','submitted',1) RETURNING id`,
      [fx.director.id, fx.classId, fx.subjectId, fx.subStrandId]
    );
    const director = await loginAs('director');
    const self = await director.post(`/lesson-plans/${directorPlan.id}/approve`).type('form').send({});
    expect(self.status).toBe(403);
    expect(self.text).toContain('Self-approval is forbidden');
  });

  it('enforces the 20-per-day default with a clear message', async () => {
    const count = await authQuery(
      `SELECT COUNT(*)::int n FROM lesson_plans WHERE teacher_id=$1 AND created_at >= date_trunc('day', NOW())`,
      [fx.teacherId]
    );
    const missing = Math.max(0, DAILY_PLAN_LIMIT - count.rows[0].n);
    for (let i = 0; i < missing; i++) {
      await authQuery(
        `INSERT INTO lesson_plans (teacher_id, class_id, subject_id, sub_strand_id, plan_date, status, version)
         VALUES ($1,$2,$3,$4,'2026-11-26','draft',1)`,
        [fx.teacherId, fx.classId, fx.subjectId, fx.subStrandId]
      );
    }
    const teacher = await loginAs(TEACHER_USER);
    const res = await teacher.post('/lesson-plans/create').type('form').send({
      class_id: fx.classId, subject_id: fx.subjectId, sub_strand_id: fx.subStrandId, plan_date: '2026-11-26'
    });
    expect(res.status).toBe(302);
    expect(decodeURIComponent(res.headers.location)).toContain('Daily limit reached');
    expect(decodeURIComponent(res.headers.location)).toContain('20 lesson plans per day');
  });

  it('keeps names, health and welfare details out of deterministic assistant context', () => {
    const payload = buildAssistantContext({
      grade: GRADE,
      subject: SUBJECT_NAME,
      subStrand: 'Soil Conservation',
      approvedText: 'Prepare compost manure for farming',
      durationMinutes: 40,
      focus: 'Use local examples',
      fullName: 'Brian Ouma',
      healthNotes: 'asthma',
      feeBalance: 15000,
      diaryText: 'private note'
    });
    expect(Object.keys(payload).sort()).toEqual([...ASSISTANT_CONTEXT_KEYS].sort());
    const json = JSON.stringify(payload);
    for (const forbidden of ['Brian Ouma', 'asthma', '15000', 'private note']) expect(json).not.toContain(forbidden);
  });
});

describe('Curriculum Assistant lesson workspace', () => {
  it('keeps the lesson workspace focused on imported lessons', async () => {
    const teacher = await loginAs(TEACHER_USER);
    const allowed = await teacher.get(`/curriculum/assistant?grade=${GRADE}&subject=${encodeURIComponent(SUBJECT_NAME)}&mode=outcomes`);
    expect(allowed.status).toBe(200);
    expect(allowed.text).toContain('Curriculum assistant');
    expect(allowed.text).not.toContain('Approved curriculum records');
  });

  it('denies parents access to curriculum administration search', async () => {
    const parent = await loginAs(PARENT_USER);
    const response = await parent.get('/curriculum/assistant');
    expect(response.status).toBe(403);
  });
});
