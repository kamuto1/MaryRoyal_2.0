require('dotenv').config({ path: '.env.local' });
const request = require('supertest');
const app = require('../src/server');
(async () => {
  const agent = request.agent(app);
  await agent.get('/login');
  const login = await agent.post('/login').type('form').send({ username: 'dev', password: 'password' });
  console.log('login', login.status);
  await agent.get('/verify-2fa/skip');
  const id = '12578319-a089-4f69-b838-2e241967fa31';
  const started = Date.now();
  const res = await agent.get(`/curriculum/${id}/review`);
  console.log('review', res.status, 'ms', Date.now() - started, 'len', res.text.length);
  if (res.status !== 200) {
    const ref = res.text.match(/MRS-[A-Z0-9-]+/);
    console.log('ref', ref && ref[0]);
    console.log(res.text.slice(0, 500));
  }
  process.exit(0);
})();
