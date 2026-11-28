'use strict';

// Safe local load harness. It refuses non-loopback hosts and databases that do
// not use the mrs_loadbench_ prefix. Run the app separately against the same DB.
require('dotenv').config({ path: '.env.local' });

const crypto = require('node:crypto');
const http = require('node:http');
const { Pool } = require('pg');
const signature = require('cookie-signature');

const connectionString = process.env.DATABASE_URL || '';
const databaseUrl = new URL(connectionString);
const databaseName = decodeURIComponent(databaseUrl.pathname.replace(/^\//, ''));
const baseUrls = String(process.env.LOADTEST_BASE_URLS || process.env.LOADTEST_BASE_URL || 'http://127.0.0.1:3100')
  .split(',').map(value => new URL(value.trim()));
const sessionSecret = process.env.SESSION_SECRET || '';
const maxUsers = Number.parseInt(process.env.LOADTEST_MAX_USERS || '2000', 10);
const durationMs = Number.parseInt(process.env.LOADTEST_STAGE_SECONDS || '12', 10) * 1000;
const thinkMs = Number.parseInt(process.env.LOADTEST_THINK_MS || '10000', 10);
const maxP95Ms = Number.parseInt(process.env.LOADTEST_MAX_P95_MS || '8000', 10);
const configuredStages = String(process.env.LOADTEST_STAGE_USERS || '').split(',')
  .map(value => Number.parseInt(value.trim(), 10)).filter(Number.isInteger);
const stageUsers = configuredStages.length
  ? [...new Set(configuredStages)].filter(value => value > 0 && value <= maxUsers).sort((a, b) => a - b)
  : [1, 5, 10, 20, 40, 80, 120, 250, 500, 1000, 2000].filter(value => value <= maxUsers);
const zeroUuid = '00000000-0000-0000-0000-000000000000';

if (!['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname)
    || !databaseName.startsWith('mrs_loadbench_')) {
  throw new Error('Refusing load test: DATABASE_URL must point to a loopback mrs_loadbench_* database.');
}
if (baseUrls.some(baseUrl => !['localhost', '127.0.0.1', '::1'].includes(baseUrl.hostname))) {
  throw new Error('Refusing load test: all LOADTEST_BASE_URLS must be loopback.');
}
if (sessionSecret.length < 32 || !Number.isInteger(maxUsers) || maxUsers < 1 || maxUsers > 2000
    || durationMs < 5000 || thinkMs < 1000 || maxP95Ms < 1000) {
  throw new Error('Set a local session secret of 32+ chars and valid load-test limits.');
}

const pool = new Pool({ connectionString, max: 8 });
const agent = new http.Agent({
  // Fresh sockets avoid stale keep-alive races in the isolated local
  // multi-process harness. Database session reuse is still exercised.
  keepAlive: false,
  maxSockets: maxUsers,
  maxTotalSockets: maxUsers
});
const subjects = [
  'Mathematical Activities', 'Language Activities', 'Environmental Activities',
  'Religious Education Activities', 'Creative Activities', 'Kiswahili Language Activities',
  'English Language Activities', 'Science and Technology', 'Social Studies',
  'Psychomotor and Creative Activities'
];

function makeSessionCookie(sid) {
  return `connect.sid=${encodeURIComponent(`s:${signature.sign(sid, sessionSecret)}`)}`;
}

async function prepareFixtures() {
  await pool.query(
    `DELETE FROM "session"
     WHERE sess->'user'->>'username' LIKE 'loadbench_%'`
  );
  await pool.query(
    `INSERT INTO profiles (role, full_name, username, password_hash, status, section)
     SELECT 'teacher', 'Load Bench User ' || n,
            'loadbench_' || lpad(n::text, 4, '0'), sample.password_hash, 'active', 'upper'
     FROM generate_series(1, 2000) AS n
     CROSS JOIN (SELECT password_hash FROM profiles WHERE username = 'teacher' LIMIT 1) sample
     ON CONFLICT (username) DO NOTHING`
  );

  const users = await pool.query(
    `SELECT id, role, full_name, username, section
     FROM profiles WHERE username LIKE 'loadbench_%' ORDER BY username LIMIT 2000`
  );
  if (users.rowCount < maxUsers) throw new Error(`Only ${users.rowCount} synthetic users were prepared.`);

  await pool.query(
    `INSERT INTO classes (name, grade, section, stream, class_teacher_id)
     SELECT 'Load test ' || profile.username, 4, 'upper', 'Load test', profile.id
     FROM profiles profile
     WHERE profile.username LIKE 'loadbench_%'
     ON CONFLICT (name) DO UPDATE SET class_teacher_id = EXCLUDED.class_teacher_id`
  );
  await pool.query(
    `INSERT INTO class_subjects (class_id, subject_id, teacher_id)
     SELECT class.id, subject.id, class.class_teacher_id
     FROM classes class
     CROSS JOIN (SELECT id FROM subjects ORDER BY name LIMIT 1) subject
     WHERE class.name LIKE 'Load test loadbench_%'
     ON CONFLICT (class_id, subject_id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id`
  );
  await pool.query(
    `DELETE FROM timetable_slots slot
     USING classes class
     WHERE slot.class_id = class.id AND class.name LIKE 'Load test loadbench_%'`
  );
  const jsDay = new Date().getDay();
  const activeWeekday = jsDay >= 1 && jsDay <= 5 ? jsDay : 1;
  await pool.query(
    `INSERT INTO timetable_slots (class_id, subject_id, teacher_id, day_of_week, start_time, end_time)
     SELECT class.id, assignment.subject_id, class.class_teacher_id, $1,
            TIME '08:00', TIME '08:40'
     FROM classes class
     JOIN class_subjects assignment ON assignment.class_id = class.id
     WHERE class.name LIKE 'Load test loadbench_%'`,
    [activeWeekday]
  );

  await pool.query(
    `INSERT INTO curriculum_sources
       (grade, subject, pdf_path, uploaded_by, status, file_hash, year, source_type, uploaded_by_role)
     SELECT 4, subject, '/uploads/curriculum/loadbench-' || md5(subject) || '.csv', uploader.id,
            'approved', md5('loadbench-source-' || subject), 2027, 'school_scheme', 'developer'
     FROM unnest($1::text[]) AS subject
     CROSS JOIN (SELECT id FROM profiles WHERE username = 'dev' LIMIT 1) uploader
     WHERE NOT EXISTS (
       SELECT 1 FROM curriculum_sources existing
       WHERE existing.pdf_path = '/uploads/curriculum/loadbench-' || md5(subject) || '.csv'
     )`,
    [subjects]
  );

  await pool.query(
    `INSERT INTO curriculum_schemes
       (source_id, grade, subject, year, title, file_name, file_hash, version, status, uploaded_by)
     SELECT source.id, 4, source.subject, 2027, 'Load bench curriculum — ' || source.subject,
            'loadbench-' || md5(source.subject) || '.csv', md5('loadbench-scheme-' || source.subject),
            1, 'active', source.uploaded_by
     FROM curriculum_sources source
     WHERE source.pdf_path LIKE '/uploads/curriculum/loadbench-%'
     ON CONFLICT DO NOTHING`
  );

  await pool.query(
    `INSERT INTO curriculum_lessons
       (scheme_id, lesson_id, term, year, week, lesson_no, lesson_type, strand, sub_strand,
        outcomes, key_questions, competencies, values_text, learning_experiences, resources,
        assessment, source_text)
     SELECT scheme.id,
            'LB-G4-T' || term_no || '-W' || lpad(week_no::text, 2, '0') || '-L' || lesson_no,
            term_no, 2027, week_no, lesson_no, 'teaching',
            'Load-test strand', 'Load-test sub-strand',
            'Synthetic learning outcome for capacity testing.',
            'Synthetic inquiry question?', 'Communication and collaboration', 'Respect and teamwork',
            'Discuss, practise, and share findings with a group.', 'Cards, books, and locally available resources',
            'Teacher observation and oral questions.', 'Synthetic curriculum row for isolated local performance testing.'
     FROM curriculum_schemes scheme
     CROSS JOIN generate_series(1, 3) term_no
     CROSS JOIN generate_series(1, 10) week_no
     CROSS JOIN generate_series(1, 3) lesson_no
     WHERE scheme.title LIKE 'Load bench curriculum — %'
       AND NOT EXISTS (
         SELECT 1 FROM curriculum_lessons existing WHERE existing.scheme_id = scheme.id
       )`
  );

  const sidList = [];
  const sessionList = [];
  const expires = new Date(Date.now() + 60 * 60 * 1000);
  for (const user of users.rows) {
    const sid = crypto.randomBytes(24).toString('base64url');
    sidList.push(sid);
    sessionList.push(JSON.stringify({
      cookie: { originalMaxAge: 900000, expires: expires.toISOString(), secure: false, httpOnly: true, path: '/', sameSite: 'lax' },
      user: {
        id: user.id, role: user.role, full_name: user.full_name, username: user.username,
        section: user.section || null, totp_enabled: false, totp_verified: true, must_change_password: false
      },
      // This fixture models authenticated, established staff sessions. Cold
      // sign-in enrollment is a separate write-path scenario, not steady state.
      welfareAutoEnrolled: true
    }));
  }
  await pool.query(
    `INSERT INTO "session" (sid, sess, expire)
     SELECT sid, session_json::json, $3::timestamp
     FROM unnest($1::text[], $2::text[]) AS rows(sid, session_json)`,
    [sidList, sessionList, expires]
  );
  return users.rows.map((user, index) => ({ cookie: makeSessionCookie(sidList[index]), username: user.username }));
}

function request(path, cookie, serverIndex = 0) {
  const started = performance.now();
  return new Promise(resolve => {
    const req = http.get(new URL(path, baseUrls[serverIndex % baseUrls.length]), {
      agent,
      headers: { Cookie: cookie, Accept: 'text/html,application/json' }
    }, res => {
      let bytes = 0;
      res.on('data', chunk => { bytes += chunk.length; });
      res.on('end', () => resolve({ status: res.statusCode || 0, ms: performance.now() - started, bytes }));
    });
    req.setTimeout(30000, () => req.destroy(new Error('request timeout')));
    req.on('error', error => resolve({ status: 0, ms: performance.now() - started, error: error.message, bytes: 0 }));
  });
}

function percentile(sorted, ratio) {
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)] || 0;
}

async function runStage(users, cookies) {
  const results = [];
  const startedAt = Date.now();
  const deadline = Date.now() + durationMs;
  let cursor = 0;
  const workers = Array.from({ length: users }, async (_, workerIndex) => {
    const user = cookies[workerIndex];
    while (Date.now() < deadline) {
      const requestNumber = cursor++;
      const route = requestNumber % 5 === 0
        ? '/curriculum/assistant/options?grade=4&subject=Mathematical%20Activities&term=1&week=all&type=all'
        : '/dashboard';
      const started = Date.now();
      const result = await request(route, user.cookie, workerIndex);
      results.push({ ...result, route });
      await new Promise(resolve => setTimeout(resolve, Math.max(0, thinkMs - (Date.now() - started))));
    }
  });
  await Promise.all(workers);
  const elapsedMs = Date.now() - startedAt;
  const latencies = results.map(result => result.ms).sort((a, b) => a - b);
  const errors = results.filter(result => result.status < 200 || result.status >= 400);
  const rps = results.length / (elapsedMs / 1000);
  const routeBreakdown = Object.fromEntries([...new Set(results.map(result => result.route))].map(route => {
    const routeResults = results.filter(result => result.route === route);
    const routeLatencies = routeResults.map(result => result.ms).sort((a, b) => a - b);
    return [route, {
      requests: routeResults.length,
      p95Ms: Number(percentile(routeLatencies, 0.95).toFixed(1)),
      p99Ms: Number(percentile(routeLatencies, 0.99).toFixed(1)),
      errors: routeResults.filter(result => result.status < 200 || result.status >= 400).length
    }];
  }));
  return {
    users, requests: results.length, elapsedMs, requestsPerSecond: Number(rps.toFixed(1)),
    p50Ms: Number(percentile(latencies, 0.5).toFixed(1)),
    p95Ms: Number(percentile(latencies, 0.95).toFixed(1)),
    p99Ms: Number(percentile(latencies, 0.99).toFixed(1)),
    maxMs: Number((latencies[latencies.length - 1] || 0).toFixed(1)),
    errors: errors.length, routeBreakdown,
    errorSamples: errors.slice(0, 3).map(error => ({ status: error.status, route: error.route, error: error.error || null }))
  };
}

(async () => {
  const healthChecks = await Promise.all(baseUrls.map((_url, index) => request('/healthz', '', index)));
  if (healthChecks.some(health => health.status !== 200)) {
    throw new Error('One or more local app health checks did not return 200.');
  }
  const cookies = await prepareFixtures();
  console.log(JSON.stringify({
    environment: 'isolated local PostgreSQL + local Express',
    database: databaseName,
    appInstances: baseUrls.length,
    usersPrepared: cookies.length,
    syntheticLessons: subjects.length * 90,
    stageSeconds: durationMs / 1000,
    thinkTimeMs: thinkMs,
    maxP95Ms
  }));
  for (const users of stageUsers) {
    const result = await runStage(users, cookies.slice(0, users));
    console.log(JSON.stringify(result));
    if (result.errors || result.p95Ms > maxP95Ms) {
      console.log(`Stopping ramp: ${result.errors ? 'request errors detected' : `p95 exceeded ${maxP95Ms}ms`}.`);
      break;
    }
  }
})().catch(error => {
  console.error('Local load test failed:', error.message);
  process.exitCode = 1;
}).finally(async () => {
  agent.destroy();
  await pool.end();
});
