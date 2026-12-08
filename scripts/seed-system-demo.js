#!/usr/bin/env node
'use strict';

require('dotenv').config({ path: '.env.local' });

const { Pool } = require('pg');
const { CURRENT_SCHOOL_YEAR } = require('../src/lib/school-year');

function getLocalConnectionString() {
  if (process.env.NODE_ENV === 'production' || process.env.ALLOW_DEMO_SEED !== 'true') {
    throw new Error('Set ALLOW_DEMO_SEED=true only for a disposable local development database.');
  }

  const connectionString = process.env.DATABASE_URL
    || process.env.POSTGRES_URL
    || 'postgresql://postgres:postgres@localhost:54322/postgres';
  const databaseUrl = new URL(connectionString);
  if (!['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname)) {
    throw new Error('System demo fixtures can only be seeded into a local database.');
  }

  return connectionString;
}

async function seedSystemDemo() {
  const dryRun = process.env.DEMO_SEED_DRY_RUN === 'true';
  const pool = new Pool({ connectionString: getLocalConnectionString() });
  let client;

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const profileRows = await client.query(
      `SELECT id, username, role
       FROM profiles
       WHERE status = 'active' AND username IN ('director', 'teacher', 'headteacher', 'deputy', 'parent', 'learner', 'dev')
       ORDER BY CASE username
         WHEN 'director' THEN 1 WHEN 'teacher' THEN 2 WHEN 'headteacher' THEN 3
         WHEN 'deputy' THEN 4 WHEN 'parent' THEN 5 ELSE 6 END`
    );
    const profiles = Object.fromEntries(profileRows.rows.map(profile => [profile.username, profile]));
    const director = profiles.director;
    const teacher = profiles.teacher;
    if (!director || !teacher) {
      throw new Error('Seed the local demo accounts first; the director and teacher accounts are required.');
    }

    const targetResult = await client.query(
      `SELECT class.id AS class_id, class.name AS class_name, class.grade,
              subject.id AS subject_id, subject.name AS subject_name,
              COALESCE(assignment.teacher_id, class.class_teacher_id) AS teacher_id,
              learner.id AS learner_id, strand.id AS sub_strand_id
       FROM classes class
       JOIN class_subjects assignment ON assignment.class_id = class.id
       JOIN subjects subject ON subject.id = assignment.subject_id
       JOIN learners learner ON learner.class_id = class.id AND learner.status = 'active'
       LEFT JOIN LATERAL (
         SELECT item.id
         FROM curriculum_items item
         WHERE item.item_type = 'sub_strand' AND item.grade = class.grade
           AND LOWER(item.subject) = LOWER(subject.name)
         ORDER BY item.item_text
         LIMIT 1
       ) strand ON TRUE
       WHERE assignment.teacher_id = $1 OR class.class_teacher_id = $1
       ORDER BY class.grade, class.name, subject.name, learner.id
       LIMIT 20`,
      [teacher.id]
    );
    const targets = targetResult.rows;
    const target = targets[0];
    if (!target) {
      throw new Error('The local demo teacher must have a class, subject, and active learner.');
    }

    await client.query(
      `WITH assignments AS (
         SELECT class_subject.class_id, class_subject.subject_id,
                COALESCE(class_subject.teacher_id, class.class_teacher_id) AS teacher_id,
                ROW_NUMBER() OVER (PARTITION BY class_subject.class_id ORDER BY class_subject.subject_id) AS slot
         FROM class_subjects class_subject
         JOIN classes class ON class.id = class_subject.class_id
       )
       INSERT INTO timetable_slots (class_id, subject_id, teacher_id, day_of_week, start_time, end_time)
       SELECT assignments.class_id, assignments.subject_id, assignments.teacher_id,
              assignments.slot::int, TIME '08:00', TIME '08:40'
       FROM assignments
       WHERE assignments.slot <= 5
         AND NOT EXISTS (
           SELECT 1 FROM timetable_slots existing
           WHERE existing.class_id = assignments.class_id
             AND existing.day_of_week = assignments.slot::int
             AND existing.start_time = TIME '08:00'
         )`
    );

    const diarySubjects = [
      'DEMO: Weekly learning update',
      'DEMO: Reading practice reminder',
      'DEMO: Mathematics progress note',
      'DEMO: Class project announcement',
      'DEMO: Family learning check-in'
    ];
    for (const [index, subject] of diarySubjects.entries()) {
      const message = await client.query(
        `INSERT INTO diary_messages (sender_id, subject, body, allow_replies, grade_wide_class_id)
         SELECT $1, $2, $3, TRUE, $4
         WHERE NOT EXISTS (
           SELECT 1 FROM diary_messages WHERE sender_id = $1 AND subject = $2
         )
         RETURNING id`,
        [
          teacher.id,
          subject,
          `DEMO: This sample message helps staff and families review the class learning workflow (${index + 1}).`,
          targets[index % targets.length].class_id
        ]
      );
      const messageId = message.rows[0]?.id || (await client.query(
        'SELECT id FROM diary_messages WHERE sender_id = $1 AND subject = $2 LIMIT 1',
        [teacher.id, subject]
      )).rows[0]?.id;
      if (!messageId) throw new Error(`Could not create diary demo message: ${subject}`);

      const classId = targets[index % targets.length].class_id;
      await client.query(
        `INSERT INTO diary_message_learners (message_id, learner_id)
         SELECT $1, learner.id FROM learners learner WHERE learner.class_id = $2 AND learner.status = 'active'
         ON CONFLICT (message_id, learner_id) DO NOTHING`,
        [messageId, classId]
      );
      await client.query(
        `INSERT INTO diary_recipients (message_id, guardian_id, learner_names)
         SELECT $1, guardian.id, STRING_AGG(learner.full_name, ', ' ORDER BY learner.full_name)
         FROM diary_message_learners target
         JOIN learners learner ON learner.id = target.learner_id
         JOIN learner_guardians link ON link.learner_id = learner.id
         JOIN guardians guardian ON guardian.id = link.guardian_id
         WHERE target.message_id = $1
         GROUP BY guardian.id
         ON CONFLICT (message_id, guardian_id) DO NOTHING`,
        [messageId]
      );
    }

    const activeMember = await client.query(
      `SELECT member.id, member.user_id
       FROM welfare_members member
       WHERE member.active = TRUE
       ORDER BY member.enrolled_at
       LIMIT 1`
    );
    let welfareMember = activeMember.rows[0];
    if (!welfareMember) {
      const existingMembership = await client.query(
        'SELECT id, active FROM welfare_members WHERE user_id = $1 LIMIT 1',
        [teacher.id]
      );
      if (existingMembership.rows.length && !existingMembership.rows[0].active) {
        throw new Error('The demo teacher has an inactive welfare membership; no existing membership was changed.');
      }
      const createdMember = await client.query(
        `INSERT INTO welfare_members (user_id, enrolled_by, auto_enrolled)
         VALUES ($1, $2, TRUE)
         ON CONFLICT (user_id) DO NOTHING
         RETURNING id, user_id`,
        [teacher.id, director.id]
      );
      welfareMember = createdMember.rows[0] || (await client.query(
        'SELECT id, user_id FROM welfare_members WHERE user_id = $1 AND active = TRUE LIMIT 1',
        [teacher.id]
      )).rows[0];
    }
    if (!welfareMember) throw new Error('No active welfare member was available for demo records.');

    await client.query(
      `INSERT INTO welfare_contributions (member_id, amount, month, recorded_by, receipt_no)
       SELECT $1, 1500, month_start, $2,
              'DEMO-WELFARE-' || TO_CHAR(month_start, 'YYYYMM')
       FROM (
         SELECT (DATE_TRUNC('month', CURRENT_DATE) - (month_offset || ' months')::interval)::date AS month_start
         FROM GENERATE_SERIES(0, 5) AS month_offset
       ) months
       ON CONFLICT (member_id, month) DO NOTHING`,
      [welfareMember.id, director.id]
    );

    const pendingApplication = await createDemoWelfareApplication(client, {
      memberId: welfareMember.id,
      directorId: director.id,
      type: 'advance',
      amount: 2500,
      purpose: 'DEMO: Pending school supplies advance',
      status: 'pending'
    });
    const paidLoanApplication = await createDemoWelfareApplication(client, {
      memberId: welfareMember.id,
      directorId: director.id,
      type: 'loan',
      amount: 12000,
      purpose: 'DEMO: Approved staff development loan',
      status: 'paid_out'
    });
    if (pendingApplication) {
      const chair = profiles.headteacher || profiles.deputy || director;
      await client.query(
        `INSERT INTO welfare_approvals (application_id, approved_by, capacity, decision, reason)
         VALUES ($1, $2, 'chair', 'approve', 'DEMO: Chair review recorded.')
         ON CONFLICT (application_id, capacity) DO NOTHING`,
        [pendingApplication, chair.id]
      );
    }
    if (paidLoanApplication) {
      const chair = profiles.headteacher || profiles.deputy || director;
      await client.query(
        `INSERT INTO welfare_approvals (application_id, approved_by, capacity, decision, reason)
         VALUES ($1, $2, 'chair', 'approve', 'DEMO: Chair review recorded.'),
                ($1, $3, 'director', 'approve', 'DEMO: Director review recorded.')
         ON CONFLICT (application_id, capacity) DO NOTHING`,
        [paidLoanApplication, chair.id, director.id]
      );
      await client.query(
        `INSERT INTO welfare_loans
          (application_id, principal, interest_rate, term_months, monthly_instalment, disbursed_at, status)
         VALUES ($1, 12000, 0.015, 12, 1050, NOW(), 'active')
         ON CONFLICT (application_id) DO NOTHING`,
        [paidLoanApplication]
      );
      await client.query(
        `INSERT INTO welfare_repayments (loan_id, amount, paid_at, recorded_by, receipt_no)
         SELECT loan.id, 1050, (CURRENT_DATE - (month_offset || ' months')::interval)::date,
                $2, 'DEMO-REPAY-' || month_offset
         FROM welfare_loans loan
         CROSS JOIN GENERATE_SERIES(0, 2) AS month_offset
         WHERE loan.application_id = $1
         ON CONFLICT (receipt_no) DO NOTHING`,
        [paidLoanApplication, director.id]
      );
    }

    await client.query(
      `INSERT INTO record_of_work_submissions
        (teacher_id, class_id, subject_id, week_start, week_end, school_year, term,
         teacher_name, class_name, subject_name, entries)
       SELECT $1, $2, $3, DATE_TRUNC('week', CURRENT_DATE)::date,
              (DATE_TRUNC('week', CURRENT_DATE)::date + 6), $4, 1,
              $5, $6, $7, $8::jsonb
       WHERE NOT EXISTS (
         SELECT 1 FROM record_of_work_submissions
         WHERE teacher_id = $1 AND class_id = $2 AND subject_id = $3
           AND week_start = DATE_TRUNC('week', CURRENT_DATE)::date
           AND school_year = $4 AND term = 1
       )`,
      [
        target.teacher_id, target.class_id, target.subject_id, CURRENT_SCHOOL_YEAR,
        teacher.username, target.class_name, target.subject_name,
        JSON.stringify([
          { day: 'Monday', topic: 'DEMO: Review previous learning', status: 'completed' },
          { day: 'Wednesday', topic: 'DEMO: Guided practice and discussion', status: 'completed' },
          { day: 'Friday', topic: 'DEMO: Independent practice and reflection', status: 'completed' }
        ])
      ]
    );

    if (target.sub_strand_id) {
      await client.query(
        `WITH learners_demo AS (
           SELECT learner.id, ROW_NUMBER() OVER (ORDER BY learner.id) AS position
           FROM learners learner
           WHERE learner.class_id = $1 AND learner.status = 'active'
           LIMIT 16
         )
         INSERT INTO ratings (learner_id, sub_strand_id, class_id, term, year, rating, rated_by)
         SELECT learner.id, $2, $1, 1, $3,
                (ARRAY['exceeds','meets','approaching','not_yet'])[((learner.position - 1) % 4 + 1)::int],
                $4
         FROM learners_demo learner
         ON CONFLICT (learner_id, sub_strand_id, term, year) DO NOTHING`,
        [target.class_id, target.sub_strand_id, CURRENT_SCHOOL_YEAR, target.teacher_id]
      );
    }

    const lessonDate = await client.query('SELECT CURRENT_DATE::date AS plan_date');
    await client.query(
      `INSERT INTO lesson_plans
        (teacher_id, class_id, subject_id, sub_strand_id, plan_date, status,
         objectives, activities, resources, assessment, content)
       SELECT $1, $2, $3, $4, $5, 'saved', $6, $7, $8, $9, $10::jsonb
       WHERE NOT EXISTS (
         SELECT 1 FROM lesson_plans
         WHERE teacher_id = $1 AND class_id = $2 AND subject_id = $3 AND plan_date = $5
       )`,
      [
        target.teacher_id, target.class_id, target.subject_id, target.sub_strand_id,
        lessonDate.rows[0].plan_date,
        'DEMO: Learners explain a concept and apply it independently.',
        'DEMO: Model an example, practise together, then complete a short task.',
        'DEMO: Board, learner books, and number cards.',
        'DEMO: Check for understanding with an exit question.',
        JSON.stringify({ demo: true, steps: ['Connect', 'Model', 'Practise', 'Reflect'] })
      ]
    );

    const schemeResult = await client.query(
      `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status)
       SELECT $1, $2, $3, $4, 1, $5, 'saved'
       WHERE NOT EXISTS (
         SELECT 1 FROM schemes
         WHERE teacher_id = $1 AND subject_id = $2 AND class_id = $3
           AND term = 1 AND year = $5
       )
       RETURNING id`,
      [target.teacher_id, target.subject_id, target.class_id, target.grade, CURRENT_SCHOOL_YEAR]
    );
    const schemeId = schemeResult.rows[0]?.id || (await client.query(
      `SELECT id FROM schemes
       WHERE teacher_id = $1 AND subject_id = $2 AND class_id = $3 AND term = 1 AND year = $4
       ORDER BY created_at LIMIT 1`,
      [target.teacher_id, target.subject_id, target.class_id, CURRENT_SCHOOL_YEAR]
    )).rows[0]?.id;
    if (!schemeId) throw new Error('Could not create a demo scheme of work.');
    for (const [week, topic] of [
      [1, 'DEMO: Introduce the core idea'],
      [2, 'DEMO: Guided practice and application'],
      [3, 'DEMO: Review, assess, and extend']
    ]) {
      await client.query(
        `INSERT INTO scheme_weeks
          (scheme_id, week_number, sub_strand_id, learning_outcomes, suggested_resources, activities)
         SELECT $1, $2, $3, $4, $5, $6
         WHERE NOT EXISTS (
           SELECT 1 FROM scheme_weeks WHERE scheme_id = $1 AND week_number = $2
         )`,
        [
          schemeId, week, target.sub_strand_id,
          `${topic}; learners explain and apply the learning.`,
          'Learner books, board, and teacher-prepared practice cards.',
          'Demonstration, paired practice, and independent reflection.'
        ]
      );
    }

    await client.query(
      `INSERT INTO admissions (learner_data, status, submitted_by)
       SELECT $1::jsonb, 'submitted', $2
       WHERE NOT EXISTS (
         SELECT 1 FROM admissions WHERE learner_data->>'demo_ref' = 'school-demo-applicant-001'
       )`,
      [JSON.stringify({
        demo_ref: 'school-demo-applicant-001',
        full_name: 'Demo Applicant Amina Njoroge',
        dob: '2014-06-11',
        gender: 'female',
        residence: 'Demo Estate',
        medical_notes: 'DEMO: No known medical needs recorded.',
        guardian: {
          full_name: 'Demo Guardian Njoroge',
          phone: '0700000001',
          email: 'demo.guardian@example.test',
          relationship: 'parent',
          occupation: 'DEMO: Teacher'
        }
      }), director.id]
    );

    const leaveStaff = [teacher, profiles.headteacher, profiles.deputy].filter(Boolean);
    for (const [index, request] of [
      ['annual', 'DEMO: Annual leave sample request'],
      ['sick', 'DEMO: Sick leave review sample'],
      ['personal', 'DEMO: Personal leave sample request']
    ].entries()) {
      const staff = leaveStaff[index % leaveStaff.length];
      await client.query(
        `INSERT INTO leave_requests (staff_id, leave_type, start_date, end_date, reason, status)
         SELECT $1, $2, CURRENT_DATE + $3::int, CURRENT_DATE + $3::int + 1, $4, 'pending'
         WHERE NOT EXISTS (
           SELECT 1 FROM leave_requests WHERE staff_id = $1 AND reason = $4
         )`,
        [staff.id, request[0], 14 + (index * 7), request[1]]
      );
    }

    const complaints = [
      ['parent', 'DEMO: Request for an additional reading-club session.'],
      ['learner', 'DEMO: Please share the next science-club meeting date.']
    ];
    for (const [username, body] of complaints) {
      const requester = profiles[username];
      if (!requester) continue;
      await client.query(
        `INSERT INTO complaints (from_user_id, body, status)
         SELECT $1, $2, 'pending'
         WHERE NOT EXISTS (SELECT 1 FROM complaints WHERE body = $2)`,
        [requester.id, body]
      );
    }

    const pilotItems = [
      'DEMO: Review the attendance summary on small screens.',
      'DEMO: Confirm family contact details are easy to find.',
      'DEMO: Check that course approval is visible to school leaders.',
      'DEMO: Validate the weekly timetable print layout.',
      'DEMO: Review learner progress reporting with sample marks.',
      'DEMO: Confirm staff leave decisions are traceable.'
    ];
    for (const [index, verbatimText] of pilotItems.entries()) {
      await client.query(
        `INSERT INTO pilot_feedback_items (item_number, verbatim_text, source_document, status)
         SELECT $1, $2, 'DEMO: System walkthrough', $3
         WHERE NOT EXISTS (SELECT 1 FROM pilot_feedback_items WHERE verbatim_text = $2)`,
        [index + 1, verbatimText, ['not_started', 'in_progress', 'built', 'tested', 'open', 'not_started'][index]]
      );
    }

    const pilotReportContent = {
      demo_ref: 'school-demo-pilot-report-001',
      summary: 'Synthetic walkthrough report for reviewing pilot tracking pages.',
      findings: ['DEMO: Core school pages contain representative records.', 'DEMO: Staff feedback items are ready for review.']
    };
    await client.query(
      `INSERT INTO pilot_reports (content, status, approved_by, approved_at)
       SELECT $1::jsonb, 'draft', NULL, NULL
       WHERE NOT EXISTS (SELECT 1 FROM pilot_reports WHERE content->>'demo_ref' = $2)`,
      [JSON.stringify(pilotReportContent), pilotReportContent.demo_ref]
    );

    const supportSubject = 'DEMO: Review a sample reporting request';
    const supportConversation = await client.query(
      `INSERT INTO developer_support_conversations (requester_id, subject, priority, status)
       SELECT $1, $2, 'normal', 'open'
       WHERE NOT EXISTS (
         SELECT 1 FROM developer_support_conversations
         WHERE requester_id = $1 AND subject = $2
       )
       RETURNING id`,
      [teacher.id, supportSubject]
    );
    const conversationId = supportConversation.rows[0]?.id || (await client.query(
      `SELECT id FROM developer_support_conversations
       WHERE requester_id = $1 AND subject = $2 LIMIT 1`,
      [teacher.id, supportSubject]
    )).rows[0]?.id;
    if (!conversationId) throw new Error('Could not create a demo support conversation.');
    await client.query(
      `INSERT INTO developer_support_messages (conversation_id, author_id, body)
       SELECT $1, $2, $3
       WHERE NOT EXISTS (
         SELECT 1 FROM developer_support_messages
         WHERE conversation_id = $1 AND author_id = $2 AND body = $3
       )`,
      [conversationId, teacher.id, 'DEMO: Please confirm the sample class progress report is easy to review.']
    );

    const historicalYear = CURRENT_SCHOOL_YEAR - 1;
    await client.query(
      `INSERT INTO school_academic_years (school_year, auto_promote, created_by, updated_by)
       VALUES ($1, FALSE, $2, $2)
       ON CONFLICT (school_year) DO NOTHING`,
      [historicalYear, director.id]
    );
    await client.query(
      `WITH promotion_examples AS (
         SELECT learner.id AS learner_id, learner.class_id AS from_class_id,
                source.grade AS from_grade, target_class.id AS to_class_id,
                target_class.grade AS to_grade
         FROM learners learner
         JOIN classes source ON source.id = learner.class_id
         JOIN classes target_class ON target_class.grade = source.grade + 1
         WHERE learner.status = 'active' AND source.grade BETWEEN 1 AND 8
         ORDER BY learner.id
         LIMIT 8
       )
       INSERT INTO learner_promotion_records
         (learner_id, school_year, from_class_id, to_class_id, from_grade, to_grade, outcome, detail)
       SELECT learner_id, $1, from_class_id, to_class_id, from_grade, to_grade,
              'promoted', 'DEMO: Historical progression example; current learner placement is unchanged.'
       FROM promotion_examples
       ON CONFLICT (learner_id, school_year) DO NOTHING`,
      [historicalYear]
    );

    if (dryRun) {
      await client.query('ROLLBACK');
      console.log('System demo dry run succeeded. No rows were changed.');
    } else {
      await client.query('COMMIT');
      console.log('System demo data is ready. Existing school records were retained.');
    }
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    throw error;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

async function createDemoWelfareApplication(client, { memberId, directorId, type, amount, purpose, status }) {
  const inserted = await client.query(
    `INSERT INTO welfare_applications
      (member_id, type, amount, purpose, status, paid_out_at, paid_out_by)
     SELECT $1, $2, $3, $4, $5,
            CASE WHEN $5 = 'paid_out' THEN NOW() END,
            CASE WHEN $5 = 'paid_out' THEN $6::uuid END
     WHERE NOT EXISTS (
       SELECT 1 FROM welfare_applications WHERE member_id = $1 AND purpose = $4
     )
     RETURNING id`,
    [memberId, type, amount, purpose, status, directorId]
  );
  if (inserted.rows[0]) return inserted.rows[0].id;

  const existing = await client.query(
    'SELECT id FROM welfare_applications WHERE member_id = $1 AND purpose = $2 LIMIT 1',
    [memberId, purpose]
  );
  return existing.rows[0]?.id || null;
}

seedSystemDemo().catch(error => {
  console.error('System demo seed failed:', error.message);
  process.exitCode = 1;
});
