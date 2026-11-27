require('dotenv').config({ path: '.env.local' });
const request = require('supertest');
const { pool } = require('../src/db/connection');

const BASE_URL = 'http://localhost:3000';

async function measureStageF() {
  console.log('Measuring Stage F Core Pages and Print Views Performance...\n');

  const learnerAgent = request.agent(BASE_URL);
  await learnerAgent.post('/login').send({ username: 'learner', password: 'password' });

  const parentAgent = request.agent(BASE_URL);
  await parentAgent.post('/login').send({ username: 'parent', password: 'password' });

  const teacherAgent = request.agent(BASE_URL);
  await teacherAgent.post('/login').send({ username: 'teacher', password: 'password' });

  const htAgent = request.agent(BASE_URL);
  await htAgent.post('/login').send({ username: 'headteacher', password: 'password' });

  const accountantAgent = request.agent(BASE_URL);
  await accountantAgent.post('/login').send({ username: 'accountant', password: 'password' });

  // Get sample data
  const sampleClass = (await pool.query(`SELECT id FROM classes LIMIT 1`)).rows[0];
  const classId = sampleClass ? sampleClass.id : '';

  const sampleLearner = (await pool.query(`SELECT id FROM learners ORDER BY admission_no LIMIT 1`)).rows[0];
  const learnerId = sampleLearner ? sampleLearner.id : '';

  const sampleExam = (await pool.query(`SELECT id FROM exams ORDER BY created_at DESC LIMIT 1`)).rows[0];
  const examId = sampleExam ? sampleExam.id : '';

  const sampleStaff = (await pool.query(`SELECT id FROM profiles WHERE role = 'teacher' LIMIT 1`)).rows[0];
  const staffId = sampleStaff ? sampleStaff.id : '';

  const sampleReceipt = (await pool.query(`SELECT receipt_no FROM receipts ORDER BY id DESC LIMIT 1`)).rows[0];
  const receiptNo = sampleReceipt ? sampleReceipt.receipt_no : 'REC-2026-0001';

  let sampleScheme = (await pool.query(`SELECT id FROM schemes WHERE status = 'saved' LIMIT 1`)).rows[0];
  if (!sampleScheme) {
    sampleScheme = (await pool.query(`UPDATE schemes SET status = 'saved' WHERE id = (SELECT id FROM schemes LIMIT 1) RETURNING id`)).rows[0];
  }
  const schemeId = sampleScheme ? sampleScheme.id : '';

  const pages = [
    { name: 'Learner Home Dashboard', path: '/dashboard', agent: learnerAgent },
    { name: 'Parent Home Dashboard', path: '/dashboard', agent: parentAgent },
    { name: 'Learner Class Timetable', path: `/timetable/${classId}`, agent: learnerAgent },
    { name: 'Parent Class Timetable', path: `/timetable/${classId}`, agent: parentAgent },
    { name: 'Teacher Class Timetable', path: `/timetable/${classId}`, agent: teacherAgent },
    { name: 'Learner Complaints View', path: '/complaints', agent: learnerAgent },
    { name: 'Parent Complaints View', path: '/complaints', agent: parentAgent },
    { name: 'Parent Diary Inbox', path: '/diary', agent: parentAgent },
    { name: 'Printable Admission Slip', path: `/learners/${learnerId}/print-slip`, agent: htAgent },
    { name: 'Printable Results Sheet', path: `/exams/${examId}/results/${classId}`, agent: htAgent },
    { name: 'Printable Report Card', path: `/exams/${examId}/report-card/${learnerId}`, agent: htAgent },
    { name: 'Printable Staff Payslip', path: `/payroll/${staffId}/slip`, agent: htAgent },
    { name: 'Printable Payment Receipt', path: `/finance/receipts/${receiptNo}`, agent: htAgent },
    { name: 'Printable Scheme of Work', path: `/schemes/${schemeId}/print`, agent: teacherAgent },
    { name: 'Printable Class Timetable', path: `/timetable/${classId}`, agent: teacherAgent }
  ];

  const results = [];
  for (const page of pages) {
    const start = Date.now();
    const res = await page.agent.get(page.path);
    const duration = Date.now() - start;

    const bytes = Buffer.byteLength(res.text || '', 'utf8');
    const kb = (bytes / 1024).toFixed(2);
    const pass = bytes < 100 * 1024 && res.status === 200;

    results.push({
      name: page.name,
      path: page.path,
      status: res.status,
      kb: `${kb} KB`,
      duration: `${duration} ms`,
      pass
    });
  }

  console.log('| Page | Route | Status | Transfer Weight | Duration | < 100 KB Check |');
  console.log('|---|---|---|---|---|---|');
  results.forEach(r => {
    console.log(`| ${r.name} | \`${r.path}\` | ${r.status} | ${r.kb} | ${r.duration} | ${r.pass ? '✅ PASS' : '❌ FAIL'} |`);
  });
}

measureStageF().catch(console.error).finally(() => pool.end());
