import { authenticateTestUser } from './auth-helper.js';
/** Four school sections own their classes, timetables, teacher scope and planning. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';
import {
  SECTION_KEYS, ALL_LEARNING_AREAS, sectionForGrade, sectionOf,
  teachingPeriodsForSection
} from '../../src/lib/school-sections';

const USERNAME = `section_teacher_${Date.now()}`;
let createdProfileId = null;

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

afterAll(async () => {
  if (createdProfileId) {
    await authQuery('DELETE FROM audit_log WHERE actor_id=$1', [createdProfileId]);
    await authQuery('UPDATE classes SET class_teacher_id=NULL WHERE class_teacher_id=$1', [createdProfileId]);
    await authQuery('DELETE FROM class_subjects WHERE teacher_id=$1', [createdProfileId]);
    await authQuery('DELETE FROM teacher_subjects WHERE teacher_id=$1', [createdProfileId]);
    await authQuery('DELETE FROM profiles WHERE id=$1', [createdProfileId]);
  }
});

describe('School sections', () => {
  it('covers PG, PP1, PP2, Grades 1-9 in four sections', async () => {
    expect(SECTION_KEYS).toEqual(['eye', 'lower', 'upper', 'jss']);
    const rows = (await authQuery('SELECT name, grade, section FROM classes ORDER BY grade, name')).rows;
    for (const name of ['PG', 'PP1', 'PP2', 'Grade 1', 'Grade 2', 'Grade 3',
      'Grade 4', 'Grade 5', 'Grade 6', 'Grade 7', 'Grade 8', 'Grade 9']) {
      expect(rows.some(row => row.name === name), `${name} must exist`).toBe(true);
    }
    expect(sectionForGrade(0)).toBe('eye');
    expect(sectionForGrade(2)).toBe('lower');
    expect(sectionForGrade(5)).toBe('upper');
    expect(sectionForGrade(8)).toBe('jss');
    expect(sectionOf({ name: 'PP2', grade: 0 })).toBe('eye');
  });

  it('gives every section a distinct timetable shape', () => {
    const shapes = SECTION_KEYS.map(key => {
      const periods = teachingPeriodsForSection(key);
      return `${periods.length}:${periods[0].start}-${periods[periods.length - 1].end}`;
    });
    expect(new Set(shapes).size).toBe(4);
  });

  it('requires a section when a teacher account is created', async () => {
    const head = await loginAs('headteacher');
    const grade1 = await authQueryOne(`SELECT id FROM classes WHERE name='Grade 1'`);
    const bad = await head.post('/staff/create').type('form').send({
      full_name: 'Section Test Teacher', username: USERNAME, role: 'teacher',
      class_id: grade1.id
    });
    expect(bad.status).toBe(200);
    expect(bad.text).toContain('Choose the section for this teacher');
    expect(await authQueryOne('SELECT id FROM profiles WHERE username=$1', [USERNAME])).toBeNull();

    const wrong = await head.post('/staff/create').type('form').send({
      full_name: 'Section Test Teacher', username: USERNAME, role: 'teacher',
      section: 'jss', class_id: grade1.id
    });
    expect(wrong.status).toBe(200);
    expect(wrong.text).toContain('belongs to Lower Classes');

    const ok = await head.post('/staff/create').type('form').send({
      full_name: 'Section Test Teacher', username: USERNAME, role: 'teacher',
      section: 'lower', class_id: grade1.id
    });
    expect(ok.status).toBe(200);
    expect(ok.text).toContain('temporary password');
    const profile = await authQueryOne('SELECT id, section FROM profiles WHERE username=$1', [USERNAME]);
    expect(profile.section).toBe('lower');
    createdProfileId = profile.id;
    await authQuery(
      `UPDATE profiles SET must_change_password=FALSE, profile_completed=TRUE,
        password_hash=crypt('password', gen_salt('bf')) WHERE id=$1`, [profile.id]
    );
  });

  it('shows only the teacher section in classes, timetable and lesson planning', async () => {
    const teacher = await loginAs(USERNAME);
    const classesPage = await teacher.get('/classes');
    expect(classesPage.status, classesPage.headers.location || '').toBe(200);
    const cardNames = [...classesPage.text.matchAll(/<h3 class="card-title"[^>]*>([^<]+)<\/h3>/g)].map(m => m[1].trim());
    expect(cardNames.includes('Grade 1')).toBe(true);
    expect(cardNames.includes('Grade 9')).toBe(false);

    const planPage = await teacher.get('/lesson-plans/create');
    expect(planPage.status).toBe(200);
    const planOptions = [...planPage.text.matchAll(/<option value="[0-9a-f-]+"[^>]*>([^<]+)<\/option>/g)].map(m => m[1].trim());
    expect(planOptions.some(name => name.includes('Grade 1'))).toBe(true);
    expect(planOptions.some(name => name.includes('Grade 9'))).toBe(false);

    const grade1 = await authQueryOne(`SELECT id FROM classes WHERE name='Grade 1'`);
    const timetable = await teacher.get(`/timetable/${grade1.id}`);
    expect(timetable.status).toBe(200);
    expect(timetable.text).toContain('Lower Classes timetable');
    const ttOptions = [...timetable.text.matchAll(/href="\/timetable\/[0-9a-f-]+"[^>]*>([^<]+)<\/a>/g)].map(m => m[1].trim());
    expect(ttOptions.includes('Grade 1')).toBe(true);
    expect(ttOptions.includes('Grade 9')).toBe(false);
  });

  it('offers class and subject dropdowns on the marks sheet', async () => {
    const head = await loginAs('headteacher');
    const stamp = Date.now();
    const exam = await authQueryOne(
      `INSERT INTO exams (name, term, year, status, max_marks, created_by)
       VALUES ($1, 1, 2098, 'active', 100, (SELECT id FROM profiles WHERE username='headteacher'))
       RETURNING id`,
      [`School sections marks fixture ${stamp}`]
    );
    const grade1 = await authQueryOne(`SELECT id FROM classes WHERE name='Grade 1'`);
    const subject = await authQueryOne(
      `INSERT INTO subjects (name, code) VALUES ($1, $2) RETURNING id, name`,
      [`School sections subject ${stamp}`, `SS-${stamp}`]
    );
    const developer = await authQueryOne(`SELECT id FROM profiles WHERE username='dev'`);
    const source = await authQueryOne(
      `INSERT INTO curriculum_sources
       (grade, subject, pdf_path, uploaded_by, status, file_hash, term, year,
        processing_status, processing_progress, source_type, uploaded_by_role)
       VALUES (1,$1,$2,$3,'approved',$4,1,2098,'completed',100,'school_scheme','developer')
       RETURNING id`,
      [subject.name, `/uploads/curriculum/school-sections-${stamp}.pdf`, developer.id,
        `school-sections-source-${stamp}`]
    );
    const scheme = await authQueryOne(
      `INSERT INTO curriculum_schemes
       (source_id, grade, subject, year, title, file_name, file_hash, version, status, uploaded_by)
       VALUES ($1,1,$2,2098,$3,'fixture.csv',$4,1,'active',$5) RETURNING id`,
      [source.id, subject.name, `School sections fixture ${stamp}`, `school-sections-scheme-${stamp}`, developer.id]
    );
    try {
      const page = await head.get(`/exams/${exam.id}/marks/${grade1.id}/${subject.id}`);
      expect(page.status).toBe(200);
      expect(page.text).toContain('marks_class_id');
      expect(page.text).toContain('marks_subject_id');
      expect(page.text).toContain('Open mark sheet');
    } finally {
      await authQuery(`DELETE FROM curriculum_schemes WHERE id=$1`, [scheme.id]);
      await authQuery(`DELETE FROM curriculum_sources WHERE id=$1`, [source.id]);
      await authQuery(`DELETE FROM subjects WHERE id=$1`, [subject.id]);
      await authQuery(`DELETE FROM exams WHERE id=$1`, [exam.id]);
    }
  });

  it('uploads one design without a term and lists all learning areas', async () => {
    const developer = await loginAs('dev');
    const page = await developer.get('/curriculum/upload');
    expect(page.status).toBe(200);
    expect(page.text).not.toContain('name="term"');
    for (const area of ALL_LEARNING_AREAS) expect(page.text).toContain(area);
  });
});
