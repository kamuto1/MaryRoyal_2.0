import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { authQuery, authQueryOne, queryOne, runWithSecurityContext } from '../../src/db/connection';

const allRoles = ['developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'teacher', 'non_teaching_staff', 'secretary', 'accountant', 'learner', 'parent'];
const asUser = (id, role, fn) => runWithSecurityContext({ id, role }, fn);

describe('PostgreSQL RLS access boundaries', () => {
  let fixture = {};

  beforeAll(async () => {
    fixture.principals = {};
    for (const role of allRoles) {
      fixture.principals[role] = await authQueryOne(`SELECT id FROM profiles WHERE role=$1 ORDER BY username LIMIT 1`, [role]);
      if (!fixture.principals[role]) throw new Error(`Missing seeded principal for role ${role}.`);
    }
    fixture.requester = await authQueryOne(`SELECT id FROM profiles WHERE role='teacher' ORDER BY username LIMIT 1`);
    fixture.unassignedWork = await authQueryOne(
      `SELECT cs.teacher_id AS owner_id, cs.class_id, cs.subject_id, l.id AS learner_id,
              l.user_id AS learner_user_id
       FROM class_subjects cs
       JOIN profiles owner ON owner.id=cs.teacher_id AND owner.role='teacher'
       JOIN classes c ON c.id=cs.class_id
       JOIN subjects s ON s.id=cs.subject_id
       JOIN learners l ON l.class_id=c.id AND l.status='active' AND l.user_id IS NOT NULL
       WHERE cs.teacher_id <> $1 AND c.class_teacher_id IS DISTINCT FROM $1
         AND NOT EXISTS (SELECT 1 FROM class_subjects mine WHERE mine.class_id=c.id AND mine.teacher_id=$1)
       ORDER BY cs.created_at, l.created_at LIMIT 1`, [fixture.requester.id]);
    fixture.otherLearner = await authQueryOne(
      `SELECT l.id, l.user_id FROM learners l WHERE l.status='active' AND l.user_id IS NOT NULL AND l.user_id <> $1 AND l.class_id <> $2 LIMIT 1`,
      [fixture.unassignedWork.learner_user_id, fixture.unassignedWork.class_id]
    );
    fixture.requester = await authQueryOne(`SELECT id FROM profiles WHERE role='teacher' AND id <> $1 ORDER BY username LIMIT 1`, [fixture.unassignedWork.owner_id]);
    fixture.parent = await authQueryOne(`SELECT p.id FROM profiles p JOIN guardians g ON g.user_id=p.id WHERE p.role='parent' ORDER BY p.username LIMIT 1`);
    fixture.unlinkedLearner = await authQueryOne(
      `SELECT l.id FROM learners l WHERE l.status='active' AND NOT EXISTS (
         SELECT 1 FROM guardians g JOIN learner_guardians lg ON lg.guardian_id=g.id WHERE g.user_id=$1 AND lg.learner_id=l.id
       ) LIMIT 1`, [fixture.parent.id]);
    fixture.otherMark = await authQueryOne(
      `SELECT m.id FROM marks m WHERE NOT EXISTS (
         SELECT 1 FROM class_subjects cs WHERE cs.class_id=m.class_id AND cs.subject_id=m.subject_id AND cs.teacher_id=$1
       ) LIMIT 1`, [fixture.requester.id]);
    if (!fixture.requester || !fixture.unassignedWork || !fixture.otherLearner || !fixture.parent || !fixture.unlinkedLearner || !fixture.otherMark) {
      throw new Error('Seeded access-control fixtures are incomplete.');
    }

    fixture.unapprovedItem = await authQueryOne(
      `INSERT INTO curriculum_items (grade,subject,item_type,item_text,source_page)
       SELECT c.grade,s.name,'sub_strand','RLS integration fixture',1
       FROM classes c JOIN subjects s ON s.name='Agriculture' WHERE c.grade=4
       LIMIT 1 RETURNING id`
    );
    fixture.lessonPlan = await authQueryOne(
      `INSERT INTO lesson_plans (teacher_id,class_id,subject_id,sub_strand_id,plan_date,status,version,objectives,activities,resources,assessment)
       VALUES ($1,$2,$3,$4,CURRENT_DATE,'saved',1,'Fixture objective','Fixture activity','Fixture resources','Fixture assessment') RETURNING id`,
      [fixture.unassignedWork.owner_id,fixture.unassignedWork.class_id,fixture.unassignedWork.subject_id,fixture.unapprovedItem.id]
    );
    fixture.rating = await authQueryOne(
      `INSERT INTO ratings (learner_id,sub_strand_id,class_id,term,year,rating,rated_by)
       VALUES ($1,$2,$3,3,2099,'meets',$4) RETURNING id`,
      [fixture.unassignedWork.learner_id,fixture.unapprovedItem.id,fixture.unassignedWork.class_id,fixture.unassignedWork.owner_id]
    );
    fixture.payroll = await authQueryOne(
      `INSERT INTO staff_payroll (staff_id,basic_salary,allowances,deductions)
       VALUES ($1,1,'{}'::jsonb,'{}'::jsonb) RETURNING id`, [fixture.requester.id]
    );
  });

  afterAll(async () => {
    if (fixture.rating?.id) await authQuery(`DELETE FROM ratings WHERE id=$1`, [fixture.rating.id]);
    if (fixture.lessonPlan?.id) await authQuery(`DELETE FROM lesson_plans WHERE id=$1`, [fixture.lessonPlan.id]);
    if (fixture.unapprovedItem?.id) await authQuery(`DELETE FROM curriculum_items WHERE id=$1`, [fixture.unapprovedItem.id]);
    if (fixture.payroll?.id) await authQuery(`DELETE FROM staff_payroll WHERE id=$1`, [fixture.payroll.id]);
  });

  it('allows a profile principal to read only its own profile for all 11 roles', async () => {
    for (const role of allRoles) {
      const principal = fixture.principals[role];
      const own = await asUser(principal.id, role, () => queryOne(`SELECT id FROM profiles WHERE id=$1`, [principal.id]));
      const other = await asUser(principal.id, role, () => queryOne(`SELECT id FROM profiles WHERE id=$1`, [fixture.principals.developer.id]));
      expect(own?.id, role).toBe(principal.id);
      if (['learner', 'parent'].includes(role)) expect(other, role).toBeNull();
    }
  });

  it('prevents a user from changing their own role or account status', async () => {
    await expect(asUser(fixture.principals.teacher.id, 'teacher', () =>
      queryOne(`UPDATE profiles SET role='director' WHERE id=$1 RETURNING id`, [fixture.principals.teacher.id])
    )).rejects.toThrow('Only a Director may change profile role or status');
  });

  it('blocks learners from other learners and parents from unlinked learners', async () => {
    const learnerRead = await asUser(fixture.unassignedWork.learner_user_id, 'learner', () =>
      queryOne(`SELECT id FROM learners WHERE id=$1`, [fixture.otherLearner.id]));
    const parentRead = await asUser(fixture.parent.id, 'parent', () =>
      queryOne(`SELECT id FROM learners WHERE id=$1`, [fixture.unlinkedLearner.id]));
    expect(learnerRead).toBeNull();
    expect(parentRead).toBeNull();
  });

  it('blocks teachers from unapproved curriculum, another teacher’s ratings and lesson plans, and unassigned marks', async () => {
    const principal = fixture.requester;
    const curriculum = await asUser(principal.id, 'teacher', () =>
      queryOne(`SELECT id FROM curriculum_items WHERE id=$1`, [fixture.unapprovedItem.id]));
    const rating = await asUser(principal.id, 'teacher', () =>
      queryOne(`SELECT id FROM ratings WHERE id=$1`, [fixture.rating.id]));
    const plan = await asUser(principal.id, 'teacher', () =>
      queryOne(`SELECT id FROM lesson_plans WHERE id=$1`, [fixture.lessonPlan.id]));
    const mark = await asUser(principal.id, 'teacher', () =>
      queryOne(`SELECT id FROM marks WHERE id=$1`, [fixture.otherMark.id]));
    expect(curriculum).toBeNull();
    expect(rating).toBeNull();
    expect(plan).toBeNull();
    expect(mark).toBeNull();
  });

  it('restricts payroll rows to Director, Head Teacher and Accountant', async () => {
    for (const role of ['developer','teacher','senior_teacher','deputy','secretary','learner','parent','non_teaching_staff']) {
      const row = await asUser(fixture.requester.id, role, () => queryOne(`SELECT id FROM staff_payroll WHERE id=$1`, [fixture.payroll.id]));
      expect(row, role).toBeNull();
    }
    for (const role of ['director','head_teacher','accountant']) {
      const row = await asUser(fixture.requester.id, role, () => queryOne(`SELECT id FROM staff_payroll WHERE id=$1`, [fixture.payroll.id]));
      expect(row?.id, role).toBe(fixture.payroll.id);
    }
  });
});
