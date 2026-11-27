require('dotenv').config({ path: '.env.local' });
const request = require('supertest');
const app = 'http://localhost:3000';
(async () => {
  const agent = request.agent(app);
  await agent.get('/login');
  await agent.post('/login').type('form').send({ username: 'learner', password: 'password' });
  const res = await agent.get('/exams/36ef7863-9f07-41c7-961d-21d6d1edda4d/report-card/e50b1487-7c51-4278-acd7-bec9e0cc4df0');
  const i = res.text.indexOf('/exams/36ef7863-9f07-41c7-961d-21d6d1edda4d/report-card"');
  console.log('index', i);
  console.log(res.text.slice(i - 300, i + 200));
  process.exit(0);
})();
