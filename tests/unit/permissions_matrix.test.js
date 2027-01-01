/** DEC-052: the recorded permission table must match the implementation. */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const read = (p) => fs.readFileSync(path.resolve(p), 'utf8');

describe('DEC-052 role permission matrix', () => {
  it('records every role and capability in DECISIONS.md', () => {
    const doc = read('DECISIONS.md');
    for (const role of ['Developer', 'Head Teacher', 'Deputy', 'Senior Teacher', 'Teacher',
      'Director', 'Non-teaching staff', 'Secretary, Accountant', 'Learner, Parent']) {
      expect(doc, `${role} must appear in the matrix`).toContain(`| ${role} |`);
    }
    expect(doc).toContain('Yes, not own');
  });

  it('matches upload and verification roles in the code', () => {
    const curriculum = read('src/routes/curriculum.js');
    const uploadLine = curriculum.match(/const UPLOAD_ROLES = \[[^\]]*\]/)[0];
    expect(uploadLine).toContain("'developer'");
    expect(uploadLine).toContain("'head_teacher'");
    expect(uploadLine).toContain("'deputy'");
    expect(uploadLine).toContain("'senior_teacher'");
    expect(curriculum).toMatch(/const VERIFY_ROLES = \['developer', 'head_teacher', 'deputy', 'senior_teacher', 'director'\]/);
    const schemes = read('src/routes/schemes.js');
    // Step 5 / DEC-057: the verifier set excludes the Director and the author.
    expect(schemes).toContain("requireRole('deputy', 'senior_teacher', 'head_teacher', 'developer')");
  });

  it('allows school management roles to edit timetable times', () => {
    const timetable = read('src/routes/timetable.js');
    const manageRoles = timetable.match(/const MANAGE_ROLES = \[[^\]]*\]/)[0];
    expect(manageRoles).toContain("'head_teacher'");
    expect(manageRoles).toContain("'deputy'");
    expect(manageRoles).toContain("'senior_teacher'");
  });

  it('enforces read-only class viewing without widening write access', () => {
    const migration = read('supabase/migrations/023_read_only_class_view.sql');
    expect(migration).toContain('app_can_view_class');
    expect(migration).toContain('app_can_access_class(target_class)');
    expect(migration).toContain('FOR SELECT TO mrs_app');
    // Write policies must still use the assignment-aware predicate.
    for (const file of ['005_phase1_phase2_rls.sql', '006_rls_teacher_scope.sql']) {
      expect(read(`supabase/migrations/${file}`)).toContain('app_can_access_class');
    }
  });
});
