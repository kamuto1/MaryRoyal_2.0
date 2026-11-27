require('dotenv').config({ path: '.env.local' });
const request = require('supertest');
const { queryOne } = require('../src/db/connection');

const BASE_URL = 'http://localhost:3000';

async function measureDiary() {
  console.log('Measuring Diary Pages Performance against running server...\n');

  const teacherAgent = request.agent(BASE_URL);
  await teacherAgent.get('/login');
  await teacherAgent.post('/login').send({ username: 'teacher', password: 'password' });

  const parentAgent = request.agent(BASE_URL);
  await parentAgent.get('/login');
  await parentAgent.post('/login').send({ username: 'parent', password: 'password' });

  // Get sample message id
  const msg = await queryOne(`SELECT id FROM diary_messages ORDER BY sent_at DESC LIMIT 1`);
  const msgId = msg ? msg.id : '';

  const pages = [
    { name: 'Teacher Diary Hub', path: '/diary', agent: teacherAgent },
    { name: 'Teacher Compose Screen', path: '/diary/compose', agent: teacherAgent },
    { name: 'Parent Diary Inbox', path: '/diary', agent: parentAgent },
  ];

  if (msgId) {
    pages.push({ name: 'Diary Thread View', path: `/diary/${msgId}`, agent: teacherAgent });
  }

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

  console.log('| Page | Path | Status | Transfer Weight | Duration | < 100 KB Check |');
  console.log('|---|---|---|---|---|---|');
  results.forEach(r => {
    console.log(`| ${r.name} | \`${r.path}\` | ${r.status} | ${r.kb} | ${r.duration} | ${r.pass ? '✅ PASS' : '❌ FAIL'} |`);
  });
}

measureDiary().catch(console.error).finally(() => process.exit(0));
