/** Step 5: old populated records are archived with a reason, never deleted. */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { pool, authQuery, authQueryOne } from '../../src/db/connection';

describe('Archive before rebuild', () => {
  it('applies the archive migrations to legacy curriculum and derived drafts', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`CREATE TEMP TABLE curriculum_items (
        id uuid PRIMARY KEY, source_text text, source_page int, superseded_at timestamptz,
        archived boolean NOT NULL DEFAULT FALSE, archived_at timestamptz, archived_reason text
      ) ON COMMIT DROP`);
      await client.query(`CREATE TEMP TABLE schemes (
        id uuid PRIMARY KEY, archived boolean NOT NULL DEFAULT FALSE, archived_at timestamptz,
        archived_reason text, approval_origin text, design_id uuid
      ) ON COMMIT DROP`);
      await client.query(`CREATE TEMP TABLE scheme_weeks (
        id uuid PRIMARY KEY, scheme_id uuid, archived boolean NOT NULL DEFAULT FALSE,
        archived_at timestamptz, archived_reason text
      ) ON COMMIT DROP`);
      await client.query(`CREATE TEMP TABLE lesson_plans (
        id uuid PRIMARY KEY, archived boolean NOT NULL DEFAULT FALSE, archived_at timestamptz,
        archived_reason text, status text, scheme_entry_id uuid
      ) ON COMMIT DROP`);
      const itemId = '00000000-0000-4000-8000-000000000001';
      const schemeId = '00000000-0000-4000-8000-000000000002';
      const weekId = '00000000-0000-4000-8000-000000000003';
      await client.query(`INSERT INTO curriculum_items (id, source_text, source_page) VALUES ($1,'verbatim source fixture',2)`, [itemId]);
      await client.query(`INSERT INTO schemes (id, approval_origin, design_id) VALUES ($1,'script',$1)`, [schemeId]);
      await client.query(`INSERT INTO scheme_weeks (id, scheme_id) VALUES ($1,$2)`, [weekId, schemeId]);
      await client.query(`INSERT INTO lesson_plans (id, status, scheme_entry_id) VALUES ('00000000-0000-4000-8000-000000000004','draft',$1)`, [weekId]);

      await client.query(fs.readFileSync('supabase/migrations/044_archive_legacy_extraction.sql', 'utf8'));
      await client.query(fs.readFileSync('supabase/migrations/045_legacy_reason.sql', 'utf8'));

      const legacy = (await client.query(`SELECT extraction_version, superseded_at, archived, archived_at, archived_reason FROM curriculum_items WHERE id=$1`, [itemId])).rows[0];
      expect(legacy.extraction_version).toBe('legacy');
      expect(legacy.superseded_at).toBeTruthy();
      expect(legacy.archived).toBe(true);
      expect(legacy.archived_at).toBeTruthy();
      expect(legacy.archived_reason).toContain('DEC-061');
      expect((await client.query(`SELECT archived, archived_reason FROM schemes WHERE id=$1`, [schemeId])).rows[0]).toMatchObject({ archived: true });
      expect((await client.query(`SELECT archived FROM scheme_weeks WHERE id=$1`, [weekId])).rows[0].archived).toBe(true);
      expect((await client.query(`SELECT archived FROM lesson_plans WHERE scheme_entry_id=$1`, [weekId])).rows[0].archived).toBe(true);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('leaves no legacy source-text item visible to teachers', async () => {
    const visible = await authQueryOne(
      `SELECT COUNT(*)::int AS n FROM curriculum_items
       WHERE extraction_version = 'legacy' AND source_text IS NOT NULL
         AND (superseded_at IS NULL OR archived = FALSE)`
    );
    expect(visible.n).toBe(0);
  });

  it('keeps archived schemes, weeks and plans with a reason', async () => {
    for (const table of ['schemes', 'scheme_weeks', 'lesson_plans']) {
      const row = await authQueryOne(
        `SELECT COUNT(*) FILTER (WHERE archived = TRUE AND archived_reason IS NOT NULL)::int AS with_reason,
                COUNT(*) FILTER (WHERE archived = TRUE AND archived_reason IS NULL)::int AS without_reason
         FROM ${table}`
      );
      expect(row.without_reason, `${table} archived rows without a reason`).toBe(0);
    }
  });
});
