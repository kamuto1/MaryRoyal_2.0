import { authenticateTestUser } from './auth-helper.js';
/** DEC-054: role updates for welfare, staff visibility, uploads and markings. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

const createdIds = [];
let fx = {};

beforeAll(async () => {
  fx.class = await authQueryOne(`SELECT id, grade FROM classes WHERE grade = 4 LIMIT 1`);
  fx.teacher = await authQueryOne(`SELECT id FROM profiles WHERE username='teacher'`);
  fx.subject = await authQueryOne(`SELECT id, name FROM subjects WHERE name='Mathematics'`);
});

afterAll(async () => {
  for (const id of createdIds) {
    await authQuery(`DELETE FROM "session" WHERE sess->'user'->>'id'=$1`, [id]);
    await authQuery(`DELETE FROM welfare_members WHERE user_id=$1`, [id]);
    await authQuery(`DELETE FROM staff_payroll WHERE staff_id=$1`, [id]);
    await authQuery(`DELETE FROM audit_log WHERE actor_id=$1`, [id]);
    await authQuery(`DELETE FROM profiles WHERE id=$1`, [id]);
  }
});

async function createStaff(head, role, extra = {}) {
  const username = `role_${role}_${Date.now().toString(36)}${createdIds.length}`;
  const res = await head.post('/staff/create').type('form').send({
    full_name: `Role ${role}`, username, role,
      ...(['teacher','senior_teacher'].includes(role) ? { section: 'upper' } : {}),
      ...extra
  });
  expect(res.status, res.text.slice(0, 200)).toBe(200);
  const profile = await authQueryOne(`SELECT id FROM profiles WHERE username=$1`, [username]);
  createdIds.push(profile.id);
  return profile;
}

describe('DEC-054 role updates', () => {
  it('puts Overview first and preserves sidebar scroll across page loads', async () => {
    const director = await loginAs('director');
    const page = await director.get('/leave');
    expect(page.status).toBe(200);

    const headings = [...page.text.matchAll(/class="sidebar-heading">([^<]+)<\/div>/g)]
      .map(match => match[1]);
    expect(headings[0]).toBe('Overview');
    expect(headings[1]).toBe('People');
    expect(page.text).toContain('data-nav-scroll-area="sidebar"');
    expect(page.text).toContain('data-nav-scroll-area="mobile"');
    expect(page.text).toContain('sessionStorage.setItem');
  });

  it('auto-enrols every staff role in welfare', async () => {
    const head = await loginAs('headteacher');
    const director = await loginAs('director');
    const developer = await loginAs('dev');
    for (const role of ['secretary', 'accountant', 'non_teaching_staff', 'deputy', 'head_teacher', 'director', 'teacher']) {
      const creator = role === 'director' ? developer : (role === 'head_teacher' ? director : head);
      const profile = await createStaff(creator, role);
      const member = await authQueryOne(`SELECT user_id, auto_enrolled FROM welfare_members WHERE user_id=$1`, [profile.id]);
      expect(member, `${role} must be auto-enrolled`).not.toBeNull();
      expect(member.auto_enrolled).toBe(true);
    }
  });

  it('hides staff from the Deputy and exams/classes from the Developer', async () => {
    const deputy = await loginAs('deputy');
    expect((await deputy.get('/staff')).status).toBe(403);
    expect((await deputy.get(`/staff/${fx.teacher.id}`)).status).toBe(403);
    const dev = await loginAs('dev');
    expect((await dev.get('/exams')).status).toBe(403);
    expect((await dev.get('/classes')).status).toBe(403);
  });

  it('gives Senior Teacher Classes and the teacher/senior nav tabs', async () => {
    const st = await loginAs('seniorteacher');
    expect((await st.get('/classes')).status).toBe(200);
    const dash = await st.get('/dashboard');
    expect(dash.text).toContain('/classes');
  });

  it('lets the Secretary view attendance but not mark it', async () => {
    const secretary = await loginAs('secretary');
    const view = await secretary.get(`/attendance/${fx.class.id}?date=2099-04-01`);
    expect(view.status).toBe(200);
    expect(view.text).toContain('View only');
    expect(view.text).not.toContain('Save Register');
    const post = await secretary.post(`/attendance/${fx.class.id}`).type('form').send({
      date: '2099-04-01', attendance: {}
    });
    expect(post.status).toBe(403);
    expect((await secretary.get('/attendance/daily-register')).status).toBe(200);
  });

  it('lets the Secretary complete a staff profile and hides the form afterwards', async () => {
    const head = await loginAs('headteacher');
    const profile = await createStaff(head, 'teacher');
    const secretary = await loginAs('secretary');
    expect((await secretary.post(`/staff/${profile.id}/complete`).type('form').send({
      qualifications: 'B.Ed', tsc_number: 'TSC-999'
    })).status).toBe(302);
    const after = await secretary.get(`/staff/${profile.id}`);
    expect(after.text).not.toContain('Profile incomplete');
    expect(after.text).not.toContain('KRA PIN');
    expect(after.text).not.toContain('TSC number');
  });

  it('hides the fee balance from the learner dashboard', async () => {
    const learner = await loginAs('learner');
    const dash = await learner.get('/dashboard');
    expect(dash.text).toContain('Fee Status');
    expect(dash.text).not.toContain('Fee Balance');
  });

  it('allows only the upload roles to open curriculum upload (DEC-055)', async () => {
    for (const username of ['teacher', 'learner', 'parent', 'director']) {
      const agent = await loginAs(username);
      expect((await agent.get('/curriculum/upload')).status).toBe(403);
    }
    for (const username of ['dev', 'headteacher', 'deputy', 'seniorteacher']) {
      const agent = await loginAs(username);
      expect((await agent.get('/curriculum/upload')).status).toBe(200);
    }
    const teacher = await loginAs('teacher');
    const dash = await teacher.get('/dashboard');
    expect(dash.text).toContain('/curriculum');
  });

  it('has real PP1 to Grade 9 classes and no test fixtures in the register', async () => {
    const rows = (await authQuery(`SELECT name, grade FROM classes`)).rows;
    for (const [name, grade] of [
      ['PP1', 0], ['Grade 1', 1], ['Grade 2', 2], ['Grade 3', 3],
      ['Grade 4', 4], ['Grade 5', 5], ['Grade 6', 6],
      ['Grade 7', 7], ['Grade 8', 8], ['Grade 9', 9]
    ]) {
      expect(rows, `${name} must be in the school register`).toEqual(expect.arrayContaining([
        expect.objectContaining({ name, grade })
      ]));
    }
    // Fixture classes created by tests are cleaned up, not register entries.
    expect(rows.some(r => /Crawl|Fixture|Assistant Test|Import Boundary/.test(r.name))).toBe(false);
  });

  it('lets a teacher confirm a scheme week was taught', async () => {
    const teacher = await loginAs('teacher');
    const scheme = await authQueryOne(
      `SELECT id FROM schemes WHERE teacher_id=$1 ORDER BY created_at DESC LIMIT 1`, [fx.teacher.id]
    );
    if (!scheme) return;
    const week = await authQueryOne(`SELECT id FROM scheme_weeks WHERE scheme_id=$1 LIMIT 1`, [scheme.id]);
    if (!week) return;
    expect((await teacher.post(`/schemes/${scheme.id}/weeks/${week.id}/confirm`)).status).toBe(302);
    const confirmed = await authQueryOne(`SELECT taught_confirmed_at FROM scheme_weeks WHERE id=$1`, [week.id]);
    expect(confirmed.taught_confirmed_at).not.toBeNull();
  });

  it('uses subject checkboxes and marks by taught subject', async () => {
    const html = require('fs').readFileSync(require('path').resolve('src/views/staff/create.njk'), 'utf8');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('name="subject_ids"');

    const head = await loginAs('headteacher');
    const profile = await createStaff(head, 'teacher', { subject_ids: [fx.subject.id] });
    const allocations = await authQuery(
      `SELECT grade FROM teacher_subjects WHERE teacher_id=$1 AND subject_id=$2`, [profile.id, fx.subject.id]
    );
    expect(allocations.rows.length).toBeGreaterThan(0);
  });
});
