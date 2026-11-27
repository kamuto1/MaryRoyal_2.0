#!/usr/bin/env node
'use strict';

/**
 * seed.js - Seed the database with sample data
 * Usage: node src/db/seed.js
 *
 * Creates:
 * - 1 test account per role (all 11 master-task roles)
 * - 3 classes (Grade 4, 5, 6)
 * - 8 subjects
 * - 10 teachers total (including test teacher)
 * - 60 learners (20 per class) with logins, admission numbers L0001-L0060
 * - 1 active exam (End Term 1 2027)
 * - 30 days of attendance
 * - Sample marks
 * - Fee structure (KES 15,000/term) and sample payments
 * - Guardian records
 */

require('dotenv').config({ path: '.env.local' });

const { Pool } = require('pg');
const { CURRENT_SCHOOL_YEAR } = require('../lib/school-year');

async function seed() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Demo fixtures are disabled in production.');
  }
  if (process.env.ALLOW_DEMO_SEED !== 'true') {
    throw new Error('Set ALLOW_DEMO_SEED=true only for a disposable development or test database.');
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:54322/postgres',
  });

  let client;
  try {
    client = await pool.connect();
    console.log('Connected to database. Seeding...\n');

    // Utility: hash password via pgcrypto
    async function hashPw(pw) {
      const r = await client.query("SELECT crypt($1, gen_salt('bf')) AS hash", [pw]);
      return r.rows[0].hash;
    }

    // Utility: insert profile and return id
    async function insertProfile(role, fullName, username, extra = {}) {
      const hash = await hashPw('password');
      const r = await client.query(
        `INSERT INTO profiles (role, full_name, username, password_hash, phone, email, section, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'active') RETURNING id`,
        [role, fullName, username, hash, extra.phone || null, extra.email || null, extra.section || null]
      );
      return r.rows[0].id;
    }

    // ============================
    // 1. TEST ACCOUNTS (one per role)
    // ============================
    console.log('Creating test accounts...');
    const testAccounts = [
      { role: 'developer',    fullName: 'Dev Admin',           username: 'dev' },
      { role: 'director',     fullName: 'Jane Muthoni',        username: 'director' },
      { role: 'head_teacher', fullName: 'Peter Ochieng',       username: 'headteacher' },
      { role: 'deputy',       fullName: 'Grace Wanjiku',       username: 'deputy' },
      { role: 'senior_teacher', fullName: 'Samuel Otieno',     username: 'seniorteacher', section: 'upper' },
      { role: 'non_teaching_staff', fullName: 'Rose Atieno',   username: 'staff' },
      { role: 'secretary',    fullName: 'Mary Akinyi',         username: 'secretary' },
      { role: 'accountant',   fullName: 'John Kamau',          username: 'accountant' },
      { role: 'teacher',      fullName: 'Alice Njeri',         username: 'teacher', section: 'upper' },
      { role: 'learner',      fullName: 'Brian Ouma',          username: 'learner' },
      { role: 'parent',       fullName: 'Sarah Wambui',        username: 'parent' },
    ];

    const testIds = {};
    for (const [index, acc] of testAccounts.entries()) {
      testIds[acc.role] = await insertProfile(acc.role, acc.fullName, acc.username, {
        email: `${acc.username}@mrs.ac.ke`,
        phone: `07123456${String(index + 1).padStart(2, '0')}`,
        section: acc.section || null,
      });
    }
    console.log(`  ✓ ${testAccounts.length} test accounts created (password: "password")\n`);

    // ============================
    // 2. SUBJECTS (8)
    // ============================
    console.log('Creating subjects...');
    const subjectData = [
      { name: 'Mathematics',      code: 'MATH' },
      { name: 'English',          code: 'ENG' },
      { name: 'Kiswahili',        code: 'KIS' },
      { name: 'Science',          code: 'SCI' },
      { name: 'Social Studies',   code: 'SST' },
      { name: 'CRE',              code: 'CRE' },
      { name: 'Creative Arts',    code: 'ART' },
      { name: 'Agriculture',      code: 'AGR' },
    ];

    const subjectIds = [];
    for (const s of subjectData) {
      const r = await client.query(
        `INSERT INTO subjects (name, code) VALUES ($1, $2)
         ON CONFLICT (name) DO UPDATE SET code = COALESCE(subjects.code, EXCLUDED.code)
         RETURNING id`,
        [s.name, s.code]
      );
      subjectIds.push(r.rows[0].id);
    }
    console.log(`  ✓ ${subjectIds.length} subjects created\n`);

    // ============================
    // 3. TEACHERS (10 total, including test teacher)
    // ============================
    console.log('Creating teachers...');
    const teacherNames = [
      // test teacher already created above as testIds.teacher
      'David Kiprop', 'Faith Chebet', 'Samuel Otieno', 'Ruth Mwende',
      'Daniel Kiprotich', 'Esther Nyambura', 'James Wafula', 'Hannah Jepkosgei', 'Robert Mutua',
    ];

    const teacherIds = [testIds.teacher]; // include the test teacher
    for (const name of teacherNames) {
      const uname = name.toLowerCase().replace(/\s+/g, '.');
      const id = await insertProfile('teacher', name, uname, {
        email: `${uname}@mrs.ac.ke`,
        phone: `07${String(Math.floor(Math.random() * 100000000)).padStart(8, '0')}`,
        section: 'upper',
      });
      teacherIds.push(id);
    }
    console.log(`  ✓ ${teacherIds.length} teachers total\n`);

    // ============================
    // 4. CLASSES (Grade 4, 5, 6)
    // ============================
    console.log('Creating classes...');
    const classData = [
      { name: 'Grade 4', grade: 4 },
      { name: 'Grade 5', grade: 5 },
      { name: 'Grade 6', grade: 6 },
    ];

    const classIds = [];
    for (let i = 0; i < classData.length; i++) {
      const c = classData[i];
      // Assign class teacher from first 3 teachers
      const r = await client.query(
        'INSERT INTO classes (name, grade, class_teacher_id) VALUES ($1, $2, $3) RETURNING id',
        [c.name, c.grade, teacherIds[i]]
      );
      classIds.push(r.rows[0].id);
    }
    // DEC-054: the full school register (PP1 to Grade 9). The three classes
    // above carry the synthetic learners; the rest are register-only.
    for (const [name, grade] of [
      ['PP1', 0], ['Grade 1', 1], ['Grade 2', 2], ['Grade 3', 3],
      ['Grade 7', 7], ['Grade 8', 8], ['Grade 9', 9]
    ]) {
      await client.query(
        `INSERT INTO classes (name, grade) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING`, [name, grade]
      );
    }
    console.log(`  ✓ ${classIds.length} classes created\n`);

    // ============================
    // 5. CLASS_SUBJECTS (assign teachers to subjects per class)
    // ============================
    console.log('Assigning teachers to class-subjects...');
    let csCount = 0;
    for (let ci = 0; ci < classIds.length; ci++) {
      for (let si = 0; si < subjectIds.length; si++) {
        // Distribute teachers across subjects
        const ti = (ci * subjectIds.length + si) % teacherIds.length;
        await client.query(
          'INSERT INTO class_subjects (class_id, subject_id, teacher_id) VALUES ($1, $2, $3)',
          [classIds[ci], subjectIds[si], teacherIds[ti]]
        );
        csCount++;
      }
    }
    console.log(`  ✓ ${csCount} class-subject assignments\n`);

    // ============================
    // 6. LEARNERS (60 total, 20 per class) with logins
    // ============================
    console.log('Creating learners...');
    const firstNamesMale = ['Brian', 'Kevin', 'Ian', 'Victor', 'Dennis', 'Paul', 'Moses', 'Collins', 'Felix', 'Oscar'];
    const firstNamesFemale = ['Lucy', 'Mercy', 'Joyce', 'Winnie', 'Beatrice', 'Agnes', 'Pauline', 'Diana', 'Sharon', 'Anne'];
    const lastNames = ['Ouma', 'Wanjiru', 'Kipchoge', 'Mwangi', 'Achieng', 'Cheruiyot', 'Nyong\'o', 'Odhiambo', 'Kimani', 'Njenga',
                        'Kamau', 'Atieno', 'Ndungu', 'Muthoni', 'Korir', 'Wekesa', 'Njoroge', 'Makena', 'Rotich', 'Gichuki'];

    const learnerIds = [];
    let learnerNum = 0;

    for (let ci = 0; ci < classIds.length; ci++) {
      for (let li = 0; li < 20; li++) {
        learnerNum++;
        const admNo = `L${String(learnerNum).padStart(4, '0')}`;
        const isMale = li < 10;
        const firstName = isMale ? firstNamesMale[li] : firstNamesFemale[li - 10];
        const lastName = lastNames[(ci * 20 + li) % lastNames.length];
        const fullName = `${firstName} ${lastName}`;
        const gender = isMale ? 'male' : 'female';

        // Create learner profile (login)
        const profileId = await insertProfile('learner', fullName, admNo.toLowerCase(), {
          email: `${admNo.toLowerCase()}@mrs.ac.ke`,
        });

        // For the first learner, link to the test learner account
        const userId = (learnerNum === 1) ? testIds.learner : profileId;

        // Birth date: roughly 10-12 years old
        const year = CURRENT_SCHOOL_YEAR - 10 - ci;
        const month = String((li % 12) + 1).padStart(2, '0');
        const day = String((li % 28) + 1).padStart(2, '0');

        const r = await client.query(
          `INSERT INTO learners (admission_no, full_name, class_id, dob, gender, status, user_id)
           VALUES ($1, $2, $3, $4, $5, 'active', $6) RETURNING id`,
          [admNo, fullName, classIds[ci], `${year}-${month}-${day}`, gender, userId]
        );
        learnerIds.push(r.rows[0].id);
      }
    }
    console.log(`  ✓ ${learnerIds.length} learners created (L0001-L0060)\n`);

    // ============================
    // 7. GUARDIANS + LEARNER_GUARDIANS
    // ============================
    console.log('Creating guardians...');
    const guardianNames = [
      'Sarah Wambui', 'James Mwangi', 'Elizabeth Auma', 'Peter Njoroge', 'Margaret Wanjiku',
      'Joseph Ochieng', 'Catherine Muthoni', 'Michael Kiprop', 'Anne Chebet', 'Thomas Rotich',
      'Rose Atieno', 'Daniel Kamau', 'Jane Makena', 'Patrick Wekesa', 'Grace Nyambura',
      'Stephen Kimani', 'Dorothy Jepkosgei', 'William Odhiambo', 'Helen Njenga', 'Charles Ndungu',
    ];

    const guardianIds = [];
    // Link test parent to guardian
    const testGuardianRes = await client.query(
      `INSERT INTO guardians (full_name, phone, email, relationship, id_number, occupation, user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      ['Sarah Wambui', '0712345678', 'parent@mrs.ac.ke', 'Mother', '12345678', 'Teacher', testIds.parent]
    );
    guardianIds.push(testGuardianRes.rows[0].id);

    for (let i = 1; i < guardianNames.length; i++) {
      const r = await client.query(
        `INSERT INTO guardians (full_name, phone, relationship, id_number, occupation)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [
          guardianNames[i],
          `071${String(1000000 + i).padStart(7, '0')}`,
          i % 2 === 0 ? 'Father' : 'Mother',
          String(10000000 + i),
          ['Teacher', 'Farmer', 'Trader', 'Nurse', 'Driver'][i % 5],
        ]
      );
      guardianIds.push(r.rows[0].id);
    }

    // Link guardians to learners (each guardian gets ~3 learners)
    for (let li = 0; li < learnerIds.length; li++) {
      const gi = li % guardianIds.length;
      await client.query(
        `INSERT INTO learner_guardians (learner_id, guardian_id, is_primary) VALUES ($1, $2, TRUE)`,
        [learnerIds[li], guardianIds[gi]]
      );
    }
    console.log(`  ✓ ${guardianIds.length} guardians linked to learners\n`);

    // ============================
    // 8. EXAM (1 active: End Term 1 2027)
    // ============================
    console.log('Creating exam...');
    const examRes = await client.query(
      `INSERT INTO exams (name, term, year, status, max_marks, created_by)
       VALUES ($1, 1, $2, 'active', 100, $3) RETURNING id`,
      [`End Term 1 ${CURRENT_SCHOOL_YEAR}`, CURRENT_SCHOOL_YEAR, testIds.head_teacher]
    );
    const examId = examRes.rows[0].id;
    console.log(`  ✓ Exam "End Term 1 ${CURRENT_SCHOOL_YEAR}" created\n`);

    // ============================
    // 9. MARKS (sample: all learners, all subjects, random scores)
    // ============================
    console.log('Creating sample marks...');
    let marksCount = 0;
    for (let ci = 0; ci < classIds.length; ci++) {
      const classLearnerIds = learnerIds.slice(ci * 20, (ci + 1) * 20);
      for (const learnerId of classLearnerIds) {
        for (const subjectId of subjectIds) {
          const score = Math.floor(Math.random() * 61) + 40; // 40-100
          let grade;
          if (score >= 80) grade = 'A';
          else if (score >= 70) grade = 'B';
          else if (score >= 60) grade = 'C';
          else if (score >= 50) grade = 'D';
          else grade = 'E';

          await client.query(
            `INSERT INTO marks (exam_id, learner_id, subject_id, class_id, score, grade, entered_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [examId, learnerId, subjectId, classIds[ci], score, grade, teacherIds[ci]]
          );
          marksCount++;
        }
      }
    }
    console.log(`  ✓ ${marksCount} marks entries created\n`);

    // ============================
    // 10. ATTENDANCE (30 days, all 3 classes)
    // ============================
    console.log('Creating attendance records (30 days)...');
    let attendanceCount = 0;
    // 30 weekdays starting from Jan 6 of the current school year.
    const startDate = new Date(`${CURRENT_SCHOOL_YEAR}-01-06`);
    const attendanceDates = [];
    let d = new Date(startDate);
    while (attendanceDates.length < 30) {
      const dow = d.getDay();
      if (dow >= 1 && dow <= 5) {
        attendanceDates.push(new Date(d));
      }
      d.setDate(d.getDate() + 1);
    }

    for (const date of attendanceDates) {
      const dateStr = date.toISOString().split('T')[0];
      for (let ci = 0; ci < classIds.length; ci++) {
        // Create register
        const regRes = await client.query(
          `INSERT INTO attendance_registers (class_id, date, taken_by)
           VALUES ($1, $2, $3) RETURNING id`,
          [classIds[ci], dateStr, teacherIds[ci]]
        );
        const regId = regRes.rows[0].id;

        // Mark each learner
        const classLearnerIds = learnerIds.slice(ci * 20, (ci + 1) * 20);
        for (const learnerId of classLearnerIds) {
          // 90% present
          const status = Math.random() < 0.9 ? 'present' : 'absent';
          await client.query(
            `INSERT INTO attendance_records (register_id, learner_id, status)
             VALUES ($1, $2, $3)`,
            [regId, learnerId, status]
          );
          attendanceCount++;
        }
      }
    }
    console.log(`  ✓ ${attendanceCount} attendance records across 30 days\n`);

    // ============================
    // 11. FEE STRUCTURE (KES 15,000/term)
    // ============================
    console.log('Creating fee structures...');
    for (const classId of classIds) {
      for (let term = 1; term <= 3; term++) {
        await client.query(
          `INSERT INTO fee_structures (class_id, term, year, amount, description, set_by)
           VALUES ($1, $2, $3, 15000, $4, $5)`,
          [classId, term, CURRENT_SCHOOL_YEAR, `Tuition fee Term ${term} ${CURRENT_SCHOOL_YEAR}`, testIds.accountant]
        );
      }
    }
    console.log(`  ✓ Fee structures created (KES 15,000/term × 3 classes × 3 terms)\n`);

    // ============================
    // 12. SAMPLE PAYMENTS
    // ============================
    console.log('Creating sample payments...');
    let paymentCount = 0;
    const methods = ['cash', 'mpesa', 'bank', 'mpesa', 'cash'];
    for (let li = 0; li < learnerIds.length; li++) {
      // Each learner has 1-2 payments for Term 1
      const numPayments = (li % 3 === 0) ? 2 : 1;
      for (let p = 0; p < numPayments; p++) {
        const amount = numPayments === 2 ? 7500 : (Math.random() < 0.5 ? 15000 : 10000);
        const payDay = `${CURRENT_SCHOOL_YEAR}-01-${String(5 + (li % 25) + 1).padStart(2, '0')}`;
        const method = methods[li % methods.length];
        const ref = method === 'mpesa' ? `MPE${String(100000 + li).substring(1)}` : null;

        const payRes = await client.query(
          `INSERT INTO payments (learner_id, amount, method, reference, payment_date, received_by)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [learnerIds[li], amount, method, ref, payDay, testIds.accountant]
        );

        // Create receipt
        const receiptNo = `RCP${String(paymentCount + 1).padStart(5, '0')}`;
        await client.query(
          `INSERT INTO receipts (receipt_no, payment_id, issued_by)
           VALUES ($1, $2, $3)`,
          [receiptNo, payRes.rows[0].id, testIds.accountant]
        );
        paymentCount++;
      }
    }
    console.log(`  ✓ ${paymentCount} payments with receipts\n`);

    // ============================
    // DONE
    // ============================
    console.log('═══════════════════════════════════');
    console.log('Seed complete!');
    console.log('═══════════════════════════════════');
    console.log('Test accounts (all passwords: "password"):');
    for (const acc of testAccounts) {
      console.log(`  ${acc.role.padEnd(14)} → username: ${acc.username}`);
    }
    console.log('═══════════════════════════════════');

  } catch (err) {
    console.error('Seed error:', err.message);
    console.error(err.stack);
    process.exit(1);
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

seed();
