require('dotenv').config({ path: '.env.local' });
const request = require('supertest');
const app = 'http://localhost:3000';
(async () => {
  const agent = request.agent(app);
  await agent.get('/login');
  await agent.post('/login').type('form').send({ username: 'learner', password: 'password' });
  const res = await agent.get('/exams/my-results');
  console.log('status', res.status);
  const links = [...res.text.matchAll(/href="([^"]*report-card[^"]*)"/g)].map(m => m[1]);
  console.log('report-card links:', links);
  const links2 = [...res.text.matchAll(/href="([^"]*\/exams\/[^"]*)"/g)].map(m => m[1]);
  console.log('exam links:', links2);
  process.exit(0);
})();
