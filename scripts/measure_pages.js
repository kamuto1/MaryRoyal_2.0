require('dotenv').config({ path: '.env.local' });
const request = require('supertest');
const app = require('../src/server');
const { queryOne } = require('../src/db/connection');

async function measurePages() {
  console.log('Measuring Core Page Weights and Response Times...\n');

  // Login as teacher first to get session cookie
  const agent = request.agent(app);
  await agent
    .post('/login')
    .send({ username: 'teacher', password: 'password' });

  // Login as admin/director for admin pages
  const adminAgent = request.agent(app);
  await adminAgent
    .post('/login')
    .send({ username: 'director', password: 'password' });

  // Login as headteacher for curriculum pages
  const htAgent = request.agent(app);
  await htAgent
    .post('/login')
    .send({ username: 'headteacher', password: 'password' });

  // Login as learner
  const learnerAgent = request.agent(app);
  await learnerAgent
    .post('/login')
    .send({ username: 'learner', password: 'password' });

  // Get sample IDs
  const sampleClass = await queryOne(`SELECT id FROM classes LIMIT 1`);
  const classId = sampleClass ? sampleClass.id : '';
  const sampleLearner = await queryOne(`SELECT id FROM learners LIMIT 1`);
  const learnerId = sampleLearner ? sampleLearner.id : '';
  const sampleExam = await queryOne(`SELECT id FROM exams LIMIT 1`);
  const examId = sampleExam ? sampleExam.id : '';
  const sampleSubject = await queryOne(`SELECT id FROM subjects LIMIT 1`);
  const subjectId = sampleSubject ? sampleSubject.id : '';

  const pagesToTest = [
    { name: 'Login Page', path: '/login', agent: request(app) },
    { name: 'Anonymous Feedback Form', path: '/feedback', agent: request(app) },
    { name: 'Teacher Dashboard', path: '/dashboard', agent },
    { name: 'Attendance Register', path: `/attendance/${classId}`, agent },
    { name: 'Attendance Dashboard', path: '/attendance/dashboard', agent: adminAgent },
    { name: 'Learner List', path: '/learners', agent },
    { name: 'Learner Profile', path: `/learners/${learnerId}`, agent },
    { name: 'Printable Admission Slip', path: `/learners/${learnerId}/print-slip`, agent },
    { name: 'Weekly Timetable', path: `/timetable/${classId}`, agent },
    { name: 'Curriculum Sources', path: '/curriculum', agent: htAgent },
    { name: 'Curriculum Items', path: '/curriculum/items', agent },
    { name: 'Sub-strand Ratings', path: `/curriculum/ratings/${classId}/${subjectId}`, agent },
    { name: 'Syllabus Coverage', path: `/curriculum/coverage/${classId}?subject_id=${subjectId}`, agent },
    { name: 'Head Teacher Coverage Dashboard', path: '/curriculum/dashboard', agent: adminAgent },
    { name: 'Schemes of Work List', path: '/schemes', agent },
    { name: 'Daily Lesson Plans List', path: '/lesson-plans', agent },
    { name: 'Records of Work', path: `/lesson-plans/records?class_id=${classId}&subject_id=${subjectId}`, agent },
    { name: 'Exams List', path: '/exams', agent },
    { name: 'Marks Entry Grid', path: `/exams/${examId}/marks/${classId}/${subjectId}`, agent },
    { name: 'Excel Import Preview', path: `/exams/${examId}/import?class_id=${classId}&subject_id=${subjectId}`, agent },
    { name: 'Printable Results Sheet', path: `/exams/${examId}/results/${classId}`, agent },
    { name: 'Printable Report Card', path: `/exams/${examId}/report-card/${learnerId}`, agent },
    { name: 'Finance Overview', path: '/finance', agent: adminAgent },
    { name: 'Outstanding Balances', path: '/finance/balances', agent: adminAgent },
    { name: 'Staff List', path: '/staff', agent },
    { name: 'Leave Requests', path: '/leave', agent },
    { name: 'Complaints List', path: '/complaints', agent },
    { name: 'Pilot Implementation Report', path: '/pilot', agent: adminAgent },
    { name: 'System Audit Log', path: '/audit', agent: adminAgent },
    { name: 'Learner Own Dashboard', path: '/dashboard', agent: learnerAgent }
  ];

  const results = [];

  for (const page of pagesToTest) {
    const start = Date.now();
    const res = await page.agent.get(page.path);
    const duration = Date.now() - start;

    const htmlBytes = Buffer.byteLength(res.text || '', 'utf8');
    const kbSize = (htmlBytes / 1024).toFixed(2);
    const under100kb = htmlBytes < 100 * 1024;

    results.push({
      name: page.name,
      path: page.path,
      statusCode: res.status,
      sizeBytes: htmlBytes,
      sizeKB: `${kbSize} KB`,
      durationMs: `${duration} ms`,
      pass: under100kb && res.status === 200
    });
  }

  console.log('| Page | Path | Status | Transfer Weight | Duration | < 100 KB Check |');
  console.log('|---|---|---|---|---|---|');
  results.forEach(r => {
    console.log(`| ${r.name} | \`${r.path}\` | ${r.statusCode} | **${r.sizeKB}** | ${r.durationMs} | ${r.pass ? '✅ PASS' : '❌ FAIL'} |`);
  });

  const allPass = results.every(r => r.pass);
  console.log(`\nOverall result: ${allPass ? 'ALL PAGES PASSED (< 100 KB)' : 'SOME PAGES EXCEEDED'}`);
  process.exit(allPass ? 0 : 1);
}

measurePages().catch(err => {
  console.error('Measurement error:', err);
  process.exit(1);
});
