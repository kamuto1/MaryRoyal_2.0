import { authenticateTestUser } from './auth-helper.js';
/**
 * Newly created teacher and parent accounts: one-time password, forced change,
 * class-teacher privileges, and parent/learner linkage.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

function tempPassword(text) {
  const match = text.match(/id="tempPassword"[^>]*>\s*([A-Za-z0-9_-]{12,})\s*</);
  if (!match) throw new Error('Temporary password was not shown once.');
  return match[1];
}

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password, { allowPasswordChange: true });
}

async function activate(agent, current) {
  await agent.post('/accounts/change-password').type('form').send({
    current, password: 'ChangedPass123', confirm: 'ChangedPass123'
  });
}

let fx = {};
const created = { profiles: [], classes: [] };

beforeAll(async () => {
  fx.director = await authQueryOne(`SELECT id FROM profiles WHERE username='director'`);
  fx.class = await authQueryOne(`INSERT INTO classes (name, grade, section) VALUES ($1, 8, 'jss') RETURNING id, name`,
    [`New Account Fixture ${Date.now()}`]);
  fx.learner = await authQueryOne(`
    SELECT l.id, l.admission_no FROM learners l WHERE l.status='active' AND l.class_id IS NOT NULL LIMIT 1`);
  created.classes.push(fx.class.id);
});

afterAll(async () => {
  for (const id of created.profiles) {
    await authQuery(`DELETE FROM "session" WHERE sess->'user'->>'id' = $1`, [id]);
    await authQuery(`DELETE FROM learner_guardians WHERE guardian_id IN (SELECT id FROM guardians WHERE user_id=$1)`, [id]);
    await authQuery(`DELETE FROM guardians WHERE user_id=$1`, [id]);
    await authQuery(`DELETE FROM audit_log WHERE actor_id=$1`, [id]);
    await authQuery(`UPDATE classes SET class_teacher_id=NULL WHERE class_teacher_id=$1`, [id]);
    await authQuery(`UPDATE class_subjects SET teacher_id=NULL WHERE teacher_id=$1`, [id]);
    await authQuery(`DELETE FROM staff_payroll WHERE staff_id=$1`, [id]);
    await authQuery(`DELETE FROM welfare_members WHERE user_id=$1`, [id]);
    await authQuery(`DELETE FROM profiles WHERE id=$1`, [id]);
  }
  await authQuery(`DELETE FROM classes WHERE id=$1`, [fx.class.id]);
});

describe('New teacher account', () => {
  it('shows the password once, forces a change, and opens class-teacher pages', async () => {
    const director = await loginAs('director', 'password');
    const username = `newteacher_${Date.now().toString(36)}`;
    const createdRes = await director.post('/staff/create').type('form').send({
      full_name: 'Newly Added Teacher',
      username,
      role: 'teacher',
      section: 'jss',
      class_id: fx.class.id
    });
    expect(createdRes.status).toBe(200);
    const password = tempPassword(createdRes.text);
    expect(password.length).toBeGreaterThanOrEqual(12);

    const duplicate = await director.post('/staff/create').type('form').send({
      full_name: 'Duplicate Username Teacher',
      username: ` ${username.toUpperCase()} `,
      role: 'teacher',
      section: 'jss'
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.text).toContain('has already been taken');

    const profile = await authQueryOne('SELECT id, must_change_password FROM profiles WHERE username=$1', [username]);
    expect(profile).not.toBeNull();
    created.profiles.push(profile.id);
    expect(profile.must_change_password).toBe(true);

    const teacher = await loginAs(username, password);
    const forced = await teacher.get('/dashboard');
    expect(forced.status).toBe(302);
    expect(forced.headers.location).toBe('/accounts/change-password');
    const changePage = await teacher.get(forced.headers.location);
    expect(changePage.status).toBe(200);
    expect(changePage.text).toContain('Temporary password');
    expect(changePage.text).not.toContain('The page you are looking for does not exist');
    await activate(teacher, password);

    for (const path of ['/dashboard', `/attendance/${fx.class.id}`, `/timetable/${fx.class.id}`, '/exams', '/curriculum/items', '/lesson-plans/records', '/learners']) {
      const res = await teacher.get(path);
      expect(res.status, `${path} returned ${res.status}`).toBe(200);
      expect(res.text).not.toContain('The page you are looking for does not exist');
    }
    const assignment = await authQueryOne('SELECT class_teacher_id FROM classes WHERE id=$1', [fx.class.id]);
    expect(assignment.class_teacher_id).toBe(profile.id);
  });
});

describe('Head Teacher staff creation and temporary-password gate', () => {
  it('lets a Head Teacher create a teacher without an RLS error', async () => {
    const head = await loginAs('headteacher', 'password');
    const username = `htteacher_${Date.now().toString(36)}`;
    const res = await head.post('/staff/create').type('form').send({
      full_name: 'Head Created Teacher', username, role: 'teacher', section: 'jss',
      phone: '0712345001', email: `${username}@school.local`
    });
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('row-level security');
    expect(res.text).not.toContain('internal server error');
    expect(tempPassword(res.text).length).toBeGreaterThanOrEqual(12);
    const profile = await authQueryOne('SELECT id, full_name, phone, email FROM profiles WHERE username=$1', [username]);
    expect(profile).toMatchObject({ full_name: 'Head Created Teacher', phone: '0712345001', email: `${username}@school.local` });
    created.profiles.push(profile.id);
  });

  it('blocks every page except change-password and logout while the temporary password is active', async () => {
    const head = await loginAs('headteacher', 'password');
    const username = `gate_${Date.now().toString(36)}`;
    const res = await head.post('/staff/create').type('form').send({
      full_name: 'Gated Teacher', username, role: 'teacher', section: 'jss'
    });
    expect(res.status).toBe(200);
    const password = tempPassword(res.text);
    const profile = await authQueryOne('SELECT id FROM profiles WHERE username=$1', [username]);
    created.profiles.push(profile.id);

    const teacher = await loginAs(username, password);
    for (const path of ['/dashboard', '/feedback', '/classes', '/learners', '/staff', '/diary']) {
      const blocked = await teacher.get(path);
      expect([302, 403], `${path} returned ${blocked.status}`).toContain(blocked.status);
      if (blocked.status === 302) expect(blocked.headers.location).toContain('/accounts/change-password');
    }
    const changePage = await teacher.get('/accounts/change-password');
    expect(changePage.status).toBe(200);
    expect(changePage.text).not.toContain('The page you are looking for does not exist');
    await activate(teacher, password);
    expect((await teacher.get('/dashboard')).status).toBe(200);
  });

  it('rejects a short password, a mismatch and reuse of the temporary password', async () => {
    const head = await loginAs('headteacher', 'password');
    const username = `pwcheck_${Date.now().toString(36)}`;
    const res = await head.post('/staff/create').type('form').send({
      full_name: 'Password Check Teacher', username, role: 'teacher', section: 'jss'
    });
    const password = tempPassword(res.text);
    const profile = await authQueryOne('SELECT id FROM profiles WHERE username=$1', [username]);
    created.profiles.push(profile.id);
    const teacher = await loginAs(username, password);
    expect((await teacher.post('/accounts/change-password').type('form').send({
      password: 'short', confirm: 'short'
    })).text).not.toContain('Password changed');
    expect((await teacher.post('/accounts/change-password').type('form').send({
      password: 'LongEnough123', confirm: 'Different123'
    })).text).not.toContain('Password changed');
    expect((await teacher.post('/accounts/change-password').type('form').send({
      password, confirm: password
    })).text).not.toContain('Password changed');
    expect(await authQueryOne('SELECT must_change_password FROM profiles WHERE id=$1', [profile.id])).toMatchObject({ must_change_password: true });
  });
});

describe('Essential-first staff profile', () => {
  it('starts incomplete and becomes complete when the remaining fields are saved', async () => {
    const head = await loginAs('headteacher', 'password');
    const username = `profile_${Date.now().toString(36)}`;
    const res = await head.post('/staff/create').type('form').send({
      full_name: 'Profile Teacher', username, role: 'teacher', section: 'jss'
    });
    expect(res.status).toBe(200);
    tempPassword(res.text);
    const profile = await authQueryOne('SELECT id, profile_completed FROM profiles WHERE username=$1', [username]);
    created.profiles.push(profile.id);
    expect(profile.profile_completed).toBe(false);

    const before = await head.get(`/staff/${profile.id}`);
    expect(before.status).toBe(200);
    expect(before.text).toContain('Profile incomplete');

    const completed = await head.post(`/staff/${profile.id}/complete`).type('form').send({
      qualifications: 'B.Ed, Kisumu', tsc_number: 'TSC-12345',
      address: 'Obunga, Kisumu', kra_pin: 'A012345678X',
      bank_name: 'Equity Bank', bank_account: '0123456789012'
    });
    expect(completed.status).toBe(302);
    expect(await authQueryOne('SELECT profile_completed FROM profiles WHERE id=$1', [profile.id]))
      .toMatchObject({ profile_completed: true });
    const after = await head.get(`/staff/${profile.id}`);
    expect(after.text).not.toContain('Profile incomplete');
    expect(after.text).toContain('TSC-12345');
    expect(after.text).toContain('A012345678X');
  });

  it('lets the Director edit staff contact, professional and payroll details', async () => {
    const director = await loginAs('director', 'password');
    const username = `editprofile_${Date.now().toString(36)}`;
    const createdStaff = await director.post('/staff/create').type('form').send({
      full_name: 'Editable Profile Teacher', username, role: 'teacher', section: 'jss'
    });
    expect(createdStaff.status).toBe(200);
    tempPassword(createdStaff.text);
    const profile = await authQueryOne('SELECT id FROM profiles WHERE username=$1', [username]);
    created.profiles.push(profile.id);

    expect((await director.get(`/staff/${profile.id}/edit`)).status).toBe(200);
    const update = await director.post(`/staff/${profile.id}/edit`).type('form').send({
      full_name: 'Updated Profile Teacher',
      email: 'updated.teacher@example.test',
      phone: '+254700000000',
      qualifications: 'Bachelor of Education',
      tsc_number: 'TSC-EDIT-123',
      address: 'Kisumu',
      kra_pin: 'A012345678X',
      nssf_no: 'NSSF-123',
      sha_no: 'SHA-123',
      bank_name: 'Example Bank',
      bank_account: '1234567890',
      basic_salary: '42000'
    });
    expect(update.status).toBe(302);
    expect(update.headers.location).toContain(`/staff/${profile.id}`);
    expect(await authQueryOne(
      'SELECT full_name, email, phone, qualifications, profile_completed FROM profiles WHERE id=$1',
      [profile.id]
    )).toMatchObject({
      full_name: 'Updated Profile Teacher',
      email: 'updated.teacher@example.test',
      phone: '+254700000000',
      qualifications: 'Bachelor of Education',
      profile_completed: true
    });
    expect(await authQueryOne(
      'SELECT kra_pin, bank_name, bank_account, basic_salary FROM staff_payroll WHERE staff_id=$1',
      [profile.id]
    )).toMatchObject({
      kra_pin: 'A012345678X',
      bank_name: 'Example Bank',
      bank_account: '1234567890',
      basic_salary: '42000'
    });
  });
});

describe('New teacher link crawl', () => {
  async function crawl(agent, pages, label) {
    const seen = new Set();
    const bad = [];
    for (const pagePath of pages) {
      const res = await agent.get(pagePath);
      expect([200, 302, 403], `${label} ${pagePath} returned ${res.status}`).toContain(res.status);
      if (res.status !== 200) continue;
      expect(res.text).not.toContain('The page you are looking for does not exist');
      const hrefs = [...res.text.matchAll(/href="(\/[^"#?]*)/g)].map(m => m[1]);
      for (const href of hrefs) {
        if (seen.has(href)) continue;
        seen.add(href);
        const target = await agent.get(href);
        expect([200, 302, 403], `${label} link ${href} returned ${target.status}`).toContain(target.status);
        if (target.status === 200 && typeof target.text === 'string') {
          expect(target.text).not.toContain('The page you are looking for does not exist');
        }
      }
    }
    return seen.size;
  }

  it('has no 404 on links shown to a newly created teacher with no class', async () => {
    const head = await loginAs('headteacher', 'password');
    const username = `crawl_${Date.now().toString(36)}`;
    const res = await head.post('/staff/create').type('form').send({
      full_name: 'Crawl Teacher', username, role: 'teacher', section: 'jss'
    });
    expect(res.status).toBe(200);
    const password = tempPassword(res.text);
    const profile = await authQueryOne('SELECT id FROM profiles WHERE username=$1', [username]);
    created.profiles.push(profile.id);
    const teacher = await loginAs(username, password);
    await activate(teacher, password);
    const checked = await crawl(teacher, ['/dashboard', `/staff/${profile.id}`, '/classes'], 'classless teacher');
    expect(checked).toBeGreaterThan(5);
  });

  it('has no 404 on links shown to a newly created class teacher', async () => {
    const head = await loginAs('headteacher', 'password');
    const username = `crawlclass_${Date.now().toString(36)}`;
    const cls = await authQueryOne(`INSERT INTO classes (name, grade, section) VALUES ($1, 5, 'upper') RETURNING id`,
      [`Crawl Class ${Date.now()}`]);
    const res = await head.post('/staff/create').type('form').send({
      full_name: 'Crawl Class Teacher', username, role: 'teacher', section: 'upper', class_id: cls.id
    });
    expect(res.status).toBe(200);
    const password = tempPassword(res.text);
    const profile = await authQueryOne('SELECT id FROM profiles WHERE username=$1', [username]);
    created.profiles.push(profile.id);
    const teacher = await loginAs(username, password);
    await activate(teacher, password);
    const checked = await crawl(teacher, ['/dashboard', `/staff/${profile.id}`, '/classes'], 'class teacher');
    expect(checked).toBeGreaterThan(5);
    await authQuery(`DELETE FROM classes WHERE id=$1`, [cls.id]);
  });
});

describe('New parent account', () => {
  it('creates a linked guardian and lets the parent sign in after changing the password', async () => {
    const director = await loginAs('director', 'password');
    const username = `newparent_${Date.now().toString(36)}`;
    const res = await director.post('/accounts/new-parent').type('form').send({
      full_name: 'Newly Added Parent',
      username,
      phone: '0712345999',
      relationship: 'Mother',
      admission_no: fx.learner.admission_no
    });
    expect(res.status).toBe(200);
    const duplicate = await director.post('/accounts/new-parent').type('form').send({
      full_name: 'Duplicate Parent',
      username: username.toUpperCase(),
      phone: '0712345998'
    });
    expect(duplicate.status).toBe(400);
    expect(duplicate.text).toContain('has already been taken');

    const password = tempPassword(res.text);
    const profile = await authQueryOne('SELECT id, must_change_password FROM profiles WHERE username=$1', [username]);
    expect(profile).not.toBeNull();
    created.profiles.push(profile.id);
    expect(profile.must_change_password).toBe(true);

    const link = await authQueryOne(`
      SELECT lg.learner_id FROM learner_guardians lg
      JOIN guardians g ON g.id=lg.guardian_id
      WHERE g.user_id=$1 AND lg.learner_id=$2`, [profile.id, fx.learner.id]);
    expect(link).not.toBeNull();

    const parent = await loginAs(username, password);
    await activate(parent, password);
    const dash = await parent.get('/dashboard');
    expect(dash.status).toBe(200);
    expect(dash.text).not.toContain('The page you are looking for does not exist');
  });
});
