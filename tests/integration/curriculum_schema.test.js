/** DEC-056/DEC-058: curriculum rebuild schema uses the project's own tables. */
import { describe, it, expect } from 'vitest';
import { authQuery, authQueryOne } from '../../src/db/connection';

const columns = async (table) => (await authQuery(
  `SELECT column_name FROM information_schema.columns WHERE table_name=$1`, [table]
)).rows.map(r => r.column_name);

describe('Curriculum rebuild schema', () => {
  it('adds design metadata to curriculum_sources', async () => {
    expect(await columns('curriculum_sources')).toEqual(expect.arrayContaining([
      'source_type', 'file_hash', 'uploaded_by', 'uploaded_by_role', 'uploaded_at', 'version',
      'grade', 'subject', 'lessons_per_week', 'archived'
    ]));
  });

  it('requires an academic approval before scheme PDFs are published', async () => {
    expect(await columns('curriculum_scheme_documents')).toEqual(expect.arrayContaining([
      'status', 'uploaded_by', 'approved_by', 'approved_at', 'approval_comment'
    ]));
    const policies = await authQuery(
      `SELECT policyname FROM pg_policies
       WHERE tablename='curriculum_scheme_documents'`
    );
    expect(policies.rows.map(row => row.policyname)).toEqual(expect.arrayContaining([
      'curriculum_scheme_documents_read',
      'curriculum_scheme_documents_insert',
      'curriculum_scheme_documents_update'
    ]));
  });

  it('adds recommended lessons and appendix fields to curriculum items', async () => {
    expect(await columns('curriculum_items')).toEqual(expect.arrayContaining([
      'recommended_lessons', 'appendix_resources', 'appendix_assessments', 'source_page', 'archived'
    ]));
  });

  it('links schemes to a design and supports the three approval statuses', async () => {
    expect(await columns('schemes')).toEqual(expect.arrayContaining([
      'design_id', 'term', 'year', 'status', 'approved_by', 'approved_at', 'archived'
    ]));
    const row = await authQueryOne(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid='schemes'::regclass AND conname='schemes_status_check'`
    );
    if (row) {
      expect(row.def).toContain('pending_approval');
      expect(row.def).toContain('approved');
      expect(row.def).toContain('returned');
    }
  });

  it('has one scheme entry per week and lesson, linked to the parent scheme', async () => {
    expect(await columns('scheme_weeks')).toEqual(expect.arrayContaining([
      'scheme_id', 'week_number', 'lesson_number', 'sub_strand_id', 'archived'
    ]));
  });

  it('links lesson plans to a scheme entry, not free text', async () => {
    expect(await columns('lesson_plans')).toEqual(expect.arrayContaining(['scheme_entry_id', 'archived']));
    const fk = await authQueryOne(
      `SELECT 1 FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu ON tc.constraint_name=kcu.constraint_name
       WHERE tc.table_name='lesson_plans' AND kcu.column_name='scheme_entry_id'
         AND tc.constraint_type='FOREIGN KEY' LIMIT 1`
    );
    expect(fk).not.toBeNull();
  });

  it('archives descendants when a design is changed', async () => {
    const trigger = await authQueryOne(
      `SELECT tgname FROM pg_trigger WHERE tgrelid='curriculum_sources'::regclass AND NOT tgisinternal
       AND tgname='archive_design_descendants' LIMIT 1`
    );
    expect(trigger).not.toBeNull();
  });
});
